import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import {
  enforceRateLimits,
  hashRateLimitValue,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import { createOrResumePaymentCheckout } from "@/lib/payments/checkout-service";
import type { GuestCancelCapabilityResult } from "@/lib/payments/crypto";
import {
  GUEST_CANCEL_COOKIE_NAME,
  buildGuestCancelCookieOptions,
  upsertGuestCancelCookieTokens,
} from "@/lib/payments/guest-cancel";
import { asPaymentAdminBridge } from "@/lib/payments/types";
import {
  evaluateMonthlyAppointmentQuota,
  loadBusinessSubscriptionOverview,
} from "@/lib/subscriptions/entitlements";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { paymentCheckoutSchema } from "@/schemas/payment";
import { getRazorpayPartnerConfig } from "@/schemas/server-env";
import { ensureRazorpayPaymentsEnabledResponse } from "@/app/api/v1/payments/feature";

export async function POST(request: NextRequest) {
  const disabledRes = ensureRazorpayPaymentsEnabledResponse();
  if (disabledRes) {
    disabledRes.headers.set("Cache-Control", "private, no-store");
    return disabledRes;
  }

  const admin = createSupabaseAdminClient();
  const { ipHash, errorResponse: ipErr } = resolveRequiredClientIp(
    request.headers,
  );
  if (ipErr || !ipHash) {
    ipErr?.headers.set("Cache-Control", "private, no-store");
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
    ipLimit.response.headers.set("Cache-Control", "private, no-store");
    return ipLimit.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiPrivateError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = paymentCheckoutSchema.safeParse(body);
  if (!parsed.success) {
    return apiPrivateError(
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
    return apiPrivateError("INTERNAL_ERROR", "Unable to verify business.", 500);
  }
  if (!business || !business.id) {
    return apiPrivateError("NOT_FOUND", "Active business not found.", 404);
  }
  if (business.require_account_for_booking && !user) {
    return apiPrivateError(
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
    targetLimit.response.headers.set("Cache-Control", "private, no-store");
    return targetLimit.response;
  }

  // Enforce monthly booking quota on new paid reservations (exempting idempotent retries).
  if (typeof admin.from === "function") {
    const paymentAdmin = asPaymentAdminBridge(admin);
    const [{ data: existingOrder }, { data: fullBiz }] = await Promise.all([
      paymentAdmin
        .from("payment_orders")
        .select("id")
        .eq("business_id", input.businessId)
        .eq("idempotency_key", input.idempotencyKey)
        .maybeSingle(),
      admin
        .from("businesses")
        .select("owner_id, timezone")
        .eq("id", input.businessId)
        .maybeSingle(),
    ]);

    if (!existingOrder && fullBiz) {
      const subOverview = await loadBusinessSubscriptionOverview(
        admin,
        input.businessId,
        fullBiz.owner_id,
        fullBiz.timezone,
      );
      const apptQuota = evaluateMonthlyAppointmentQuota({
        entitlements: subOverview.entitlements,
        monthlyAppointments: subOverview.usage.monthlyAppointments,
        enforcePlanLimits: subOverview.settings.enforce_plan_limits,
      });
      if (!apptQuota.allowed) {
        return apiPrivateError(
          "POLICY_VIOLATION",
          "This business has reached its monthly booking allowance on its current plan.",
          409,
        );
      }
    }
  }

  try {
    let guestCancelCap: GuestCancelCapabilityResult | null = null;
    const checkout = await createOrResumePaymentCheckout(input, {
      customerId: user?.id ?? null,
      adminClient: asPaymentAdminBridge(admin),
      onGuestCancelCapability: (cap) => {
        guestCancelCap = cap;
      },
    });
    const response = apiPrivateSuccess({ checkout }, 201);

    const issuedCap = guestCancelCap as GuestCancelCapabilityResult | null;
    if (!user && issuedCap) {
      const cfg = getRazorpayPartnerConfig();
      const mergedCookie = upsertGuestCancelCookieTokens(
        request.cookies.get(GUEST_CANCEL_COOKIE_NAME)?.value,
        issuedCap.token,
        cfg.oauthStateSecret,
        {
          appointmentId: checkout.appointmentId,
          paymentOrderId: checkout.paymentOrderId,
        },
      );
      response.cookies.set({
        ...buildGuestCancelCookieOptions(request, issuedCap.maxAgeSeconds),
        value: mergedCookie,
      });
    }

    return response;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Checkout failed.";
    if (message.includes("SLOT_CONFLICT")) {
      return apiPrivateError(
        "SLOT_CONFLICT",
        "That time slot is no longer available. Please choose another slot.",
        409,
      );
    }
    if (message.includes("PAYMENT_ACCOUNT_NOT_CONNECTED")) {
      return apiPrivateError(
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
      return apiPrivateError("BAD_REQUEST", message, 400);
    }
    if (message.includes("GUEST_CANCEL_")) {
      console.error("[payments/checkout] Guest capability persistence unavailable.");
      return apiPrivateError(
        "INTERNAL_ERROR",
        "Unable to initialize payment checkout.",
        503,
      );
    }
    console.error("[payments/checkout] Failed:", message);
    return apiPrivateError(
      "INTERNAL_ERROR",
      "Unable to initialize payment checkout.",
      500,
    );
  }
}
