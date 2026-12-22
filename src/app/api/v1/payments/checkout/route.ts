import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import {
  enforceRateLimits,
  hashRateLimitValue,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import { createOrResumePaymentCheckout } from "@/lib/payments/checkout-service";
import { asPaymentAdminBridge } from "@/lib/payments/types";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { paymentCheckoutSchema } from "@/schemas/payment";
import { ensureRazorpayPaymentsEnabledResponse } from "@/app/api/v1/payments/feature";

export async function POST(request: NextRequest) {
  const disabledRes = ensureRazorpayPaymentsEnabledResponse();
  if (disabledRes) return disabledRes;

  const admin = createSupabaseAdminClient();
  const { ipHash, errorResponse: ipErr } = resolveRequiredClientIp(
    request.headers,
  );
  if (ipErr || !ipHash) {
    return ipErr!;
  }

  const ipLimit = await enforceRateLimits(
    [
      {
        bucketKey: `pay-checkout:ip-1m:${ipHash}`,
        maxHits: 10,
        windowSeconds: 60,
        message: "Too many checkout attempts. Please wait a minute and try again.",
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

  const parsed = paymentCheckoutSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Invalid checkout request.",
      400,
      { issues: parsed.error.flatten().fieldErrors },
    );
  }

  const input = parsed.data;
  const supabase = await createSupabaseServerClient();
  const [
    {
      data: { user },
    },
    { data: business, error: bizErr },
  ] = await Promise.all([
    supabase.auth.getUser(),
    supabase
      .from("public_businesses")
      .select("id, require_account_for_booking")
      .eq("id", input.businessId)
      .maybeSingle(),
  ]);

  if (bizErr) {
    return apiError("INTERNAL_ERROR", "Unable to verify business.", 500);
  }
  if (!business || !business.id) {
    return apiError("NOT_FOUND", "Active business not found.", 404);
  }
  if (business.require_account_for_booking && !user) {
    return apiError(
      "UNAUTHORIZED",
      "Please sign in with a customer account before booking at this business.",
      401,
    );
  }

  const emailHash = hashRateLimitValue(input.customerEmail);
  const targetLimit = await enforceRateLimits(
    [
      {
        bucketKey: `pay-checkout:email-10m:${emailHash}`,
        maxHits: 6,
        windowSeconds: 600,
        message: "Too many checkout attempts for this email. Please wait briefly.",
      },
    ],
    { adminClient: admin },
  );
  if (!targetLimit.allowed && targetLimit.response) {
    return targetLimit.response;
  }

  try {
    const checkout = await createOrResumePaymentCheckout(input, {
      customerId: user?.id ?? null,
      adminClient: asPaymentAdminBridge(admin),
    });
    return apiSuccess({ checkout }, 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Checkout failed.";
    if (message.includes("SLOT_CONFLICT")) {
      return apiError(
        "SLOT_CONFLICT",
        "That time slot is no longer available. Please choose another slot.",
        409,
      );
    }
    if (message.includes("PAYMENT_ACCOUNT_NOT_CONNECTED")) {
      return apiError(
        "POLICY_VIOLATION",
        "This business has not connected online payments yet.",
        409,
      );
    }
    if (
      message.includes("CHECKOUT_SESSION_EXPIRED") ||
      message.includes("IDEMPOTENCY_KEY_CONFLICT") ||
      message.includes("UNSUPPORTED_CURRENCY") ||
      message.includes("INVALID_")
    ) {
      return apiError("BAD_REQUEST", message, 400);
    }
    console.error("[payments/checkout] Failed:", err);
    return apiError("INTERNAL_ERROR", "Unable to initialize payment checkout.", 500);
  }
}
