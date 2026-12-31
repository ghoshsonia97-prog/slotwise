import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import {
  enforceRateLimits,
  hashRateLimitValue,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import {
  preflightEmailDelivery,
  sendEmailWithResend,
} from "@/lib/email/resend";
import { sanitizeNextPath } from "@/lib/auth/redirect";
import { renderAuthVerificationEmail } from "@/lib/email/templates";
import { getPublicEnv } from "@/schemas/env";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { signupSchema } from "@/schemas/auth";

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
        bucketKey: `auth-signup:ip-1h:${ipHash}`,
        maxHits: 15,
        windowSeconds: 3600,
        message: "Too many signup attempts. Please try again later.",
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
    return apiPrivateError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = signupSchema.safeParse(body);
  if (!parsed.success) {
    return apiPrivateError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Invalid signup details.",
      400,
      { issues: parsed.error.flatten().fieldErrors },
    );
  }

  const preflight = preflightEmailDelivery({ to: parsed.data.email });
  if (!preflight.allowed) {
    return apiPrivateError(
      preflight.errorCode,
      preflight.error,
      preflight.httpStatus,
    );
  }

  const emailHash = hashRateLimitValue(parsed.data.email);
  const emailLimit = await enforceRateLimits(
    [
      {
        bucketKey: `auth-signup:email-10m:${emailHash}`,
        maxHits: 5,
        windowSeconds: 600,
        message: "Too many verification emails requested for this address.",
      },
    ],
    { adminClient: admin },
  );
  if (!emailLimit.allowed && emailLimit.response) {
    return emailLimit.response;
  }

  if (preflight.deliveryMode === "suppressed") {
    return apiPrivateSuccess({
      provider: "resend_isolated",
      verificationSent: false,
      suppressed: true,
    });
  }

  const appUrl = getPublicEnv().NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  const verifyNext = sanitizeNextPath(
    typeof (body as { next?: unknown })?.next === "string"
      ? (body as { next: string }).next
      : undefined,
    "/account",
  );

  if (preflight.deliveryMode === "supabase_default") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.signUp({
      email: parsed.data.email,
      password: parsed.data.password,
      options: {
        data: { full_name: parsed.data.fullName },
        emailRedirectTo: `${appUrl}/auth/callback?next=${encodeURIComponent(verifyNext)}`,
      },
    });

    if (error) {
      return apiPrivateError("BAD_REQUEST", error.message, 400);
    }

    if (data.user && data.user.identities && data.user.identities.length === 0) {
      return apiPrivateError(
        "SLOT_CONFLICT",
        "An account with this email already exists. Please sign in or reset your password.",
        409,
      );
    }

    return apiPrivateSuccess({
      provider: "supabase_default",
      verificationSent: !data.session,
      sessionEstablished: Boolean(data.session),
    });
  }

  const { data: linkData, error: linkErr } =
    await admin.auth.admin.generateLink({
      type: "signup",
      email: parsed.data.email,
      password: parsed.data.password,
      options: {
        data: { full_name: parsed.data.fullName },
        redirectTo: `${appUrl}/auth/callback`,
      },
    });

  if (linkErr || !linkData?.properties?.hashed_token) {
    const msg = linkErr?.message?.toLowerCase() ?? "";
    if (msg.includes("already") || msg.includes("registered")) {
      return apiPrivateError(
        "SLOT_CONFLICT",
        "An account with this email already exists. Please sign in or reset your password.",
        409,
      );
    }
    return apiPrivateError(
      "INTERNAL_ERROR",
      "Unable to generate verification email right now.",
      500,
    );
  }

  const verifyUrl = `${appUrl}/auth/callback?token_hash=${encodeURIComponent(
    linkData.properties.hashed_token,
  )}&type=signup&next=${encodeURIComponent(verifyNext)}`;

  const rendered = renderAuthVerificationEmail({
    appUrl,
    actionUrl: verifyUrl,
    fullName: parsed.data.fullName,
  });

  const delivery = await sendEmailWithResend({
    to: parsed.data.email,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    idempotencyKey: `auth-signup:${emailHash}:${crypto.randomUUID()}`,
  });

  if (!delivery.ok) {
    return apiPrivateError(
      "INTERNAL_ERROR",
      "Account created, but verification email delivery failed. Try resending from your account.",
      502,
    );
  }

  return apiPrivateSuccess({
    provider: delivery.provider,
    verificationSent: !delivery.suppressed,
    suppressed: Boolean(delivery.suppressed),
  });
}
