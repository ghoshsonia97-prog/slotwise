import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import {
  enforceRateLimits,
  hashRateLimitValue,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import { sanitizeNextPath } from "@/lib/auth/redirect";
import {
  preflightEmailDelivery,
  sendEmailWithResend,
} from "@/lib/email/resend";
import { renderAuthVerificationEmail } from "@/lib/email/templates";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { resendVerificationSchema } from "@/schemas/auth";
import { getPublicEnv } from "@/schemas/env";

function escapeIlikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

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
        bucketKey: `auth-resend:ip-10m:${ipHash}`,
        maxHits: 10,
        windowSeconds: 600,
        message: "Too many verification email requests. Please wait briefly.",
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

  const parsed = resendVerificationSchema.safeParse(body);
  if (!parsed.success) {
    return apiPrivateError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Enter a valid email address.",
      400,
    );
  }

  const normalizedEmail = parsed.data.email.trim().toLowerCase();

  try {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (
      user?.email &&
      user.email.trim().toLowerCase() !== normalizedEmail
    ) {
      return apiPrivateError(
        "FORBIDDEN",
        "You can only request verification for your signed-in account email.",
        403,
      );
    }
  } catch {
    // Unauthenticated callers from login-form remain supported cleanly.
  }

  const preflight = preflightEmailDelivery({ to: normalizedEmail });
  if (!preflight.allowed) {
    return apiPrivateError(
      preflight.errorCode,
      preflight.error,
      preflight.httpStatus,
    );
  }

  const emailHash = hashRateLimitValue(normalizedEmail);
  const emailLimit = await enforceRateLimits(
    [
      {
        bucketKey: `auth-resend:email-10m:${emailHash}`,
        maxHits: 4,
        windowSeconds: 600,
        message: "Too many verification requests for this email. Please wait briefly.",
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
      sent: true,
      suppressed: true,
    });
  }

  const appUrl = getPublicEnv().NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  const verifyNext = sanitizeNextPath(parsed.data.next, "/account");
  const emailRedirectTo = `${appUrl}/auth/callback?next=${encodeURIComponent(verifyNext)}`;

  if (preflight.deliveryMode === "supabase_default") {
    const supabase = await createSupabaseServerClient();
    await supabase.auth.resend({
      type: "signup",
      email: normalizedEmail,
      options: { emailRedirectTo },
    });
    return apiPrivateSuccess({
      provider: "supabase_default",
      sent: true,
    });
  }

  const { data: profile } = await admin
    .from("profiles")
    .select("id, full_name, email")
    .ilike("email", escapeIlikePattern(normalizedEmail))
    .maybeSingle();

  if (
    profile?.id &&
    String(profile.email ?? "").trim().toLowerCase() === normalizedEmail
  ) {
    const { data: userData } = await admin.auth.admin.getUserById(profile.id);
    const authUser = userData?.user;
    if (authUser && !authUser.email_confirmed_at) {
      const targetEmail = (authUser.email ?? normalizedEmail).trim();
      const { data: linkData, error: linkErr } =
        await admin.auth.admin.generateLink({
          type: "magiclink",
          email: targetEmail,
          options: { redirectTo: emailRedirectTo },
        });

      if (!linkErr && linkData?.properties?.hashed_token) {
        const verifyUrl = `${appUrl}/auth/callback?token_hash=${encodeURIComponent(
          linkData.properties.hashed_token,
        )}&type=magiclink&next=${encodeURIComponent(verifyNext)}`;
        const rendered = renderAuthVerificationEmail({
          appUrl,
          actionUrl: verifyUrl,
          fullName: profile.full_name,
        });

        const delivery = await sendEmailWithResend({
          to: targetEmail,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          idempotencyKey: `auth-resend:${emailHash}:${crypto.randomUUID()}`,
        });

        if (!delivery.ok) {
          console.error(
            "[auth/resend-verification] Delivery failed:",
            delivery.error,
          );
        }
      }
    }
  }

  return apiPrivateSuccess({
    provider: "resend",
    sent: true,
  });
}
