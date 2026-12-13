import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

const ALLOWED_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

const MAX_BYTES = 2 * 1024 * 1024; // 2MB matches Storage bucket limit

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
    return apiError(
      "FORBIDDEN",
      `Media cannot be updated while status is ${business.status}.`,
      403,
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return apiError("BAD_REQUEST", "Expected multipart form data.", 400);
  }

  const kind = formData.get("kind");
  const file = formData.get("file");

  if (kind !== "logo" && kind !== "cover") {
    return apiError("BAD_REQUEST", "Media kind must be 'logo' or 'cover'.", 400);
  }

  if (!(file instanceof File)) {
    return apiError("BAD_REQUEST", "Please choose an image file to upload.", 400);
  }

  const ext = ALLOWED_TYPES[file.type];
  if (!ext) {
    return apiError(
      "BAD_REQUEST",
      "Only PNG, JPEG, and WebP images are supported.",
      400,
    );
  }

  if (file.size <= 0 || file.size > MAX_BYTES) {
    return apiError("BAD_REQUEST", "Image file must be 2 MB or smaller.", 400);
  }

  const objectPath = `${business.id}/${kind}.${ext}`;
  const buffer = Buffer.from(await file.arrayBuffer());

  const { error: uploadError } = await supabase.storage
    .from("business-logos")
    .upload(objectPath, buffer, {
      contentType: file.type,
      upsert: true,
    });

  if (uploadError) {
    return apiError("INTERNAL_ERROR", "Unable to upload image to storage.", 500);
  }

  const {
    data: { publicUrl },
  } = supabase.storage.from("business-logos").getPublicUrl(objectPath);
  const versionedUrl = `${publicUrl}?v=${Date.now()}`;

  const updateFields =
    kind === "logo"
      ? { logo_url: versionedUrl }
      : { cover_image_url: versionedUrl };

  const { data: updatedBusiness, error: updateError } = await supabase
    .from("businesses")
    .update(updateFields)
    .eq("id", business.id)
    .select("*")
    .single();

  if (updateError) {
    return apiError("INTERNAL_ERROR", "Unable to save image URL.", 500);
  }

  const admin = createSupabaseAdminClient();
  await admin.from("audit_logs").insert({
    business_id: business.id,
    actor_id: user.id,
    action: "business.media_updated",
    target_type: "business",
    target_id: business.id,
    metadata: { kind },
  });

  return apiSuccess({
    kind,
    url: versionedUrl,
    business: updatedBusiness,
  });
}
