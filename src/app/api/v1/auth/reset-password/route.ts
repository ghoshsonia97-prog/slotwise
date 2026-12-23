import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import {
  enforceRateLimits,
  hashRateLimitValue,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import {
  isResendConfigured,
  sendEmailWithResend,
} from "@/lib/email/resend";
import { renderPasswordResetEmail } from "@/lib/email/templates";
import { getPublicEnv } from "@/schemas/env";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { resetPasswordRequestSchema } from "@/schemas/auth";

export async function POST(request: NextRequest) {
  const { ipHash, errorResponse: ipError } = resolveRequiredClientIp(
    request.headers,
  );
  if (ipError || !ipHash) {
    return ipError!;
  }

  const admin = createSupabaseAdminClient();
  const ipLimit = await enforceRateLimits(
    [
      {
        bucketKey: `auth-reset:ip-10m:${ipHash}`,
        maxHits: 10,
        windowSeconds: 600,
        message: "Too many password reset requests. Please try again shortly.",
      },
    ],
    { adminClient: admin },
  );
  if (!ipLimit.allowed && ipLimit.response) {
    return ipLimit.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = resetPasswordRequestSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Enter a valid email address.",
      400,
    );
  }

  if (!isResendConfigured()) {
    return apiSuccess({ provider: "supabase_default" });
  }

  const emailHash = hashRateLimitValue(parsed.data.email);
  const emailLimit = await enforceRateLimits(
    [
      {
        bucketKey: `auth-reset:email-10m:${emailHash}`,
        maxHits: 4,
        windowSeconds: 600,
        message: "Too many reset requests for this email. Please wait briefly.",
      },
    ],
    { adminClient: admin },
  );
  if (!emailLimit.allowed && emailLimit.response) {
    return emailLimit.response;
  }

  const appUrl = getPublicEnv().NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  const { data: linkData, error: linkErr } =
    await admin.auth.admin.generateLink({
      type: "recovery",
      email: parsed.data.email,
      options: {
        redirectTo: `${appUrl}/auth/callback?next=${encodeURIComponent("/auth/reset?mode=update")}`,
      },
    });

  // Always return a generic success message to prevent account enumeration.
  if (linkErr || !linkData?.properties?.hashed_token) {
    return apiSuccess({
      provider: "resend",
      sent: true,
    });
  }

  const resetUrl = `${appUrl}/auth/callback?token_hash=${encodeURIComponent(
    linkData.properties.hashed_token,
  )}&type=recovery&next=${encodeURIComponent("/auth/reset?mode=update")}`;

  const rendered = renderPasswordResetEmail({
    appUrl,
    actionUrl: resetUrl,
  });

  await sendEmailWithResend({
    to: parsed.data.email,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    idempotencyKey: `auth-reset:${emailHash}:${Math.floor(Date.now() / 60_000)}`,
  });

  return apiSuccess({
    provider: "resend",
    sent: true,
  });
}
