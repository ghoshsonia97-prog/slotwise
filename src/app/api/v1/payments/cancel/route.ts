import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import {
  enforceRateLimits,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import { authorizeAndCancelPaymentHold } from "@/lib/payments/checkout-service";
import {
  GUEST_CANCEL_COOKIE_NAME,
  buildGuestCancelCookieOptions,
  removeGuestCancelCookieTokens,
} from "@/lib/payments/guest-cancel";
import { asPaymentAdminBridge } from "@/lib/payments/types";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { paymentCancelSchema } from "@/schemas/payment";
import { getRazorpayPartnerConfig } from "@/schemas/server-env";
import { ensureRazorpayPaymentsEnabledResponse } from "@/app/api/v1/payments/feature";

function applyPrunedCancelCookie(
  response: ReturnType<typeof apiPrivateError> | ReturnType<typeof apiPrivateSuccess>,
  request: NextRequest,
  rawCookie: string | undefined,
  appointmentId: string,
  providerOrderId: string,
) {
  if (!rawCookie) return;
  try {
    const cfg = getRazorpayPartnerConfig();
    const pruned = removeGuestCancelCookieTokens(
      rawCookie,
      cfg.oauthStateSecret,
      { appointmentId, providerOrderId },
    );
    response.cookies.set({
      ...buildGuestCancelCookieOptions(request, pruned.maxAge),
      value: pruned.value ?? "",
    });
  } catch {
    response.cookies.set({
      ...buildGuestCancelCookieOptions(request, 0),
      value: "",
    });
  }
}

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

  const rateLimit = await enforceRateLimits(
    [
      {
        bucketKey: `pay-cancel:ip-1m:${ipHash}`,
        maxHits: 20,
        windowSeconds: 60,
        message: "Too many cancellation attempts. Please wait briefly.",
      },
    ],
    { adminClient: admin },
  );
  if (!rateLimit.allowed && rateLimit.response) {
    rateLimit.response.headers.set("Cache-Control", "private, no-store");
    return rateLimit.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiPrivateError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = paymentCancelSchema.safeParse(body);
  if (!parsed.success) {
    return apiPrivateError("BAD_REQUEST", "Invalid cancellation request.", 400);
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const rawCancelCookie = request.cookies.get(GUEST_CANCEL_COOKIE_NAME)?.value;

  try {
    const result = await authorizeAndCancelPaymentHold({
      input: parsed.data,
      authenticatedUserId: user?.id ?? null,
      cookieValue: rawCancelCookie,
      adminClient: asPaymentAdminBridge(admin),
    });

    if (!result.authorized) {
      // Uniform 403 prevents enumerating appointmentId / providerOrderId pairs or customer vs guest holds.
      const forbiddenRes = apiPrivateError(
        "FORBIDDEN",
        "You do not have permission to cancel this payment reservation.",
        403,
      );
      if (result.shouldPruneCookie) {
        applyPrunedCancelCookie(
          forbiddenRes,
          request,
          rawCancelCookie,
          parsed.data.appointmentId,
          parsed.data.providerOrderId,
        );
      }
      return forbiddenRes;
    }

    const successRes = apiPrivateSuccess({ released: result.released });
    if (result.shouldPruneCookie) {
      applyPrunedCancelCookie(
        successRes,
        request,
        rawCancelCookie,
        parsed.data.appointmentId,
        parsed.data.providerOrderId,
      );
    }
    return successRes;
  } catch (err) {
    const code = err instanceof Error ? err.message : "";
    if (code.includes("GUEST_CANCEL_CAPABILITY_UNAVAILABLE")) {
      console.error("[payments/cancel] Guest cancellation service unavailable.");
      return apiPrivateError(
        "INTERNAL_ERROR",
        "Unable to release reservation.",
        503,
      );
    }
    console.error("[payments/cancel] Failed.");
    return apiPrivateError("INTERNAL_ERROR", "Unable to release reservation.", 500);
  }
}
