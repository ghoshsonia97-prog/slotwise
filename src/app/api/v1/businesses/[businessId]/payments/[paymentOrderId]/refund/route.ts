import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import {
  enforceRateLimits,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import { initiateBusinessOrderRefund } from "@/lib/payments/refund-service";
import { asPaymentAdminBridge } from "@/lib/payments/types";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { uuidSchema } from "@/schemas/common";
import { paymentRefundSchema } from "@/schemas/payment";
import { ensureRazorpayPaymentsEnabledResponse } from "@/app/api/v1/payments/feature";

export async function POST(
  request: NextRequest,
  context: {
    params: Promise<{ businessId: string; paymentOrderId: string }>;
  },
) {
  const disabledRes = ensureRazorpayPaymentsEnabledResponse();
  if (disabledRes) return disabledRes;

  const { businessId, paymentOrderId } = await context.params;
  const orderIdCheck = uuidSchema.safeParse(paymentOrderId);
  if (!orderIdCheck.success) {
    return apiError("BAD_REQUEST", "Invalid payment order ID.", 400);
  }

  const { user, business, errorResponse } = await requireApiBusinessAccess(
    businessId,
    { requireOwner: true, requireActiveBusiness: true },
  );
  if (errorResponse || !user || !business) {
    return errorResponse!;
  }

  const { ipHash, errorResponse: ipErr } = resolveRequiredClientIp(
    request.headers,
  );
  if (ipErr || !ipHash) {
    return ipErr!;
  }

  const admin = createSupabaseAdminClient();
  const rateLimit = await enforceRateLimits(
    [
      {
        bucketKey: `refund:biz-10m:${business.id}:${ipHash}`,
        maxHits: 20,
        windowSeconds: 600,
        message: "Too many refund requests. Please wait briefly and try again.",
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

  const parsed = paymentRefundSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Invalid refund request.",
      400,
      { issues: parsed.error.flatten().fieldErrors },
    );
  }

  try {
    const result = await initiateBusinessOrderRefund(
      {
        businessId: business.id,
        paymentOrderId: orderIdCheck.data,
        actorId: user.id,
        reason: parsed.data.reason,
        amountSubunits: parsed.data.amountSubunits,
      },
      asPaymentAdminBridge(admin),
    );
    return apiSuccess({ refund: result });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Refund failed.";
    if (message.includes("PAYMENT_ORDER_NOT_FOUND")) {
      return apiError("NOT_FOUND", "Payment order not found.", 404);
    }
    if (
      message.includes("REFUND_AMOUNT_EXCEEDS_CAPTURED") ||
      message.includes("INVALID_INPUT")
    ) {
      return apiError("BAD_REQUEST", message, 400);
    }
    console.error("[payments/refund] Failed:", err);
    return apiError("INTERNAL_ERROR", "Unable to process refund request.", 500);
  }
}
