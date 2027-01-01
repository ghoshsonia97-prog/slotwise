import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { enforceRateLimits } from "@/lib/auth/rate-limit";
import {
  ALLOWED_MEDIA_MIME_TYPES,
  detectImageFormatFromBytes,
  extractBusinessLogoStoragePath,
  isAllowedMediaMimeType,
  MAX_BUSINESS_MEDIA_BYTES,
  MAX_MULTIPART_MEDIA_BYTES,
} from "@/lib/media/image-validation";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

async function readBoundedRequestBuffer(
  request: NextRequest,
  maxBytes: number,
): Promise<{ buffer: Uint8Array | null; tooLarge: boolean; readError: boolean }> {
  if (!request.body) {
    return { buffer: null, tooLarge: false, readError: true };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { buffer: null, tooLarge: true, readError: false };
      }
      chunks.push(value);
    }
  } catch {
    return { buffer: null, tooLarge: false, readError: true };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { buffer: combined, tooLarge: false, readError: false };
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { businessId } = await context.params;
  const { user, supabase, business, errorResponse } =
    await requireApiBusinessAccess(businessId, { requireOwner: true });
  if (errorResponse || !supabase || !business || !user) {
    return errorResponse!;
  }

  if (business.status === "suspended" || business.status === "archived") {
    return apiPrivateError(
      "FORBIDDEN",
      `Media cannot be updated while status is ${business.status}.`,
      403,
    );
  }

  const admin = createSupabaseAdminClient();
  const mediaLimit = await enforceRateLimits(
    [
      {
        bucketKey: `media:biz-10m:${business.id}`,
        maxHits: 15,
        windowSeconds: 600,
        message: "Too many media uploads for this business. Please wait a few minutes and try again.",
      },
    ],
    { adminClient: admin },
  );
  if (!mediaLimit.allowed && mediaLimit.response) {
    return mediaLimit.response;
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    return apiPrivateError("BAD_REQUEST", "Expected multipart form data.", 400);
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declaredBytes = Number(contentLengthHeader);
    if (
      Number.isFinite(declaredBytes) &&
      declaredBytes > MAX_MULTIPART_MEDIA_BYTES
    ) {
      return apiPrivateError("BAD_REQUEST", "Image file must be 2 MB or smaller.", 413);
    }
  }

  const bounded = await readBoundedRequestBuffer(
    request,
    MAX_MULTIPART_MEDIA_BYTES,
  );
  if (bounded.tooLarge) {
    return apiPrivateError("BAD_REQUEST", "Image file must be 2 MB or smaller.", 413);
  }
  if (bounded.readError || !bounded.buffer) {
    return apiPrivateError("BAD_REQUEST", "Expected multipart form data.", 400);
  }

  let formData: FormData;
  try {
    const bodyBlob = new Blob([bounded.buffer as BlobPart], {
      type: contentType,
    });
    formData = await new Response(bodyBlob, {
      headers: { "content-type": contentType },
    }).formData();
  } catch {
    return apiPrivateError("BAD_REQUEST", "Expected multipart form data.", 400);
  }

  const kind = formData.get("kind");
  const file = formData.get("file");

  if (kind !== "logo" && kind !== "cover") {
    return apiPrivateError("BAD_REQUEST", "Media kind must be 'logo' or 'cover'.", 400);
  }

  if (!(file instanceof File)) {
    return apiPrivateError("BAD_REQUEST", "Please choose an image file to upload.", 400);
  }

  if (!isAllowedMediaMimeType(file.type)) {
    return apiPrivateError(
      "BAD_REQUEST",
      "Only PNG, JPEG, and WebP images are supported.",
      400,
    );
  }

  if (file.size <= 0 || file.size > MAX_BUSINESS_MEDIA_BYTES) {
    return apiPrivateError("BAD_REQUEST", "Image file must be 2 MB or smaller.", 400);
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const detected = detectImageFormatFromBytes(buffer);
  if (!detected || detected.mimeType !== file.type) {
    return apiPrivateError(
      "BAD_REQUEST",
      "Uploaded file content does not match a valid PNG, JPEG, or WebP image.",
      400,
    );
  }

  const objectPath = `${business.id}/${kind}-${randomUUID()}.${ALLOWED_MEDIA_MIME_TYPES[detected.mimeType]}`;
  const previousUrl =
    kind === "logo" ? business.logo_url : business.cover_image_url;

  const { error: uploadError } = await supabase.storage
    .from("business-logos")
    .upload(objectPath, buffer, {
      contentType: detected.mimeType,
      upsert: false,
    });

  if (uploadError) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to upload image to storage.", 500);
  }

  const {
    data: { publicUrl },
  } = supabase.storage.from("business-logos").getPublicUrl(objectPath);

  const columnName = kind === "logo" ? "logo_url" : "cover_image_url";
  const updateFields =
    kind === "logo"
      ? { logo_url: publicUrl }
      : { cover_image_url: publicUrl };

  let updateQuery = supabase
    .from("businesses")
    .update(updateFields)
    .eq("id", business.id);

  updateQuery =
    previousUrl === null
      ? updateQuery.is(columnName, null)
      : updateQuery.eq(columnName, previousUrl);

  const { data: updatedBusiness, error: updateError } = await updateQuery
    .select("*")
    .maybeSingle();

  if (updateError || !updatedBusiness) {
    // Roll back only the newly uploaded file so existing valid media stays intact.
    const { error: rollbackError } = await supabase.storage
      .from("business-logos")
      .remove([objectPath]);
    if (rollbackError) {
      console.error("[media] Storage rollback failed:", rollbackError);
    }

    if (!updateError && !updatedBusiness) {
      return apiPrivateError(
        "POLICY_VIOLATION",
        "Business media was updated concurrently by another request. Please refresh and try again.",
        409,
      );
    }
    return apiPrivateError("INTERNAL_ERROR", "Unable to save image URL.", 500);
  }

  const previousObjectPath = extractBusinessLogoStoragePath(
    previousUrl,
    business.id,
  );
  if (previousObjectPath && previousObjectPath !== objectPath) {
    const { error: cleanupError } = await supabase.storage
      .from("business-logos")
      .remove([previousObjectPath]);
    if (cleanupError) {
      console.error("[media] Previous media cleanup failed:", cleanupError);
    }
  }

  await admin.from("audit_logs").insert({
    business_id: business.id,
    actor_id: user.id,
    action: "business.media_updated",
    target_type: "business",
    target_id: business.id,
    metadata: { kind, objectPath },
  });

  return apiPrivateSuccess({
    kind,
    url: publicUrl,
    business: updatedBusiness,
  });
}
