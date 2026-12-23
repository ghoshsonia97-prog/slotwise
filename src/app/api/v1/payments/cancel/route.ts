import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import {
  enforceRateLimits,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import { cancelPendingPaymentHold } from "@/lib/payments/checkout-service";
import { asPaymentAdminBridge } from "@/lib/payments/types";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { paymentCancelSchema } from "@/schemas/payment";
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
    return rateLimit.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = paymentCancelSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("BAD_REQUEST", "Invalid cancellation request.", 400);
  }

  const bridge = asPaymentAdminBridge(admin);
  const { data: orderRow, error: orderErr } = await bridge
    .from("payment_orders")
    .select("id, appointment_id")
    .eq("appointment_id", parsed.data.appointmentId)
    .eq("provider_order_id", parsed.data.providerOrderId)
    .maybeSingle();

  if (orderErr || !orderRow) {
    return apiError("NOT_FOUND", "Matching payment reservation not found.", 404);
  }

  const { data: aptRow } = await bridge
    .from("appointments")
    .select("id, customer_id")
    .eq("id", parsed.data.appointmentId)
    .maybeSingle();

  if (aptRow?.customer_id) {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user || user.id !== aptRow.customer_id) {
      return apiError(
        "FORBIDDEN",
        "You do not have permission to cancel this payment reservation.",
        403,
      );
    }
  }

  try {
    const result = await cancelPendingPaymentHold(parsed.data, bridge);
    return apiSuccess(result);
  } catch (err) {
    console.error("[payments/cancel] Failed:", err);
    return apiError("INTERNAL_ERROR", "Unable to release reservation.", 500);
  }
}
