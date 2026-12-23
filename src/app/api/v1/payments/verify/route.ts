import type { NextRequest } from "next/server";
import { after } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import {
  enforceRateLimits,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import {
  enqueuePaidBookingConfirmedNotifications,
  enqueuePaymentFailureAlert,
  flushPendingNotificationsSafely,
} from "@/lib/notifications/booking-events";
import { verifyAndConfirmCheckoutPayment } from "@/lib/payments/checkout-service";
import { asPaymentAdminBridge } from "@/lib/payments/types";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { paymentVerifySchema } from "@/schemas/payment";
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
        bucketKey: `pay-verify:ip-1m:${ipHash}`,
        maxHits: 20,
        windowSeconds: 60,
        message: "Too many payment verification attempts. Please wait briefly.",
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

  const parsed = paymentVerifySchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Invalid payment verification payload.",
      400,
    );
  }

  try {
    const result = await verifyAndConfirmCheckoutPayment(parsed.data, {
      adminClient: asPaymentAdminBridge(admin),
    });

    if (
      result.outcome === "amount_mismatch_refund_required" ||
      result.outcome === "captured_after_expiry" ||
      result.outcome === "captured_before_expiry_reported_late" ||
      result.outcome === "capture_timing_unknown"
    ) {
      await enqueuePaymentFailureAlert(
        {
          appointmentId: result.appointment_id,
          businessId: result.business_id,
          idempotencyKey: `payment_failed:${result.payment_order_id}`,
          reason:
            "Your payment hold expired or did not match the expected amount. Any captured amount has been flagged for refund.",
        },
        admin,
      ).catch((notifyErr) =>
        console.error("[payments/verify] Failure notification error:", notifyErr),
      );

      try {
        after(() => flushPendingNotificationsSafely({ limit: 10 }));
      } catch {
        void flushPendingNotificationsSafely({ limit: 10 });
      }

      return apiError(
        "POLICY_VIOLATION",
        "Your payment hold expired or did not match the expected amount. Any captured amount has been flagged for automatic/merchant refund.",
        409,
        { verification: result },
      );
    }

    await enqueuePaidBookingConfirmedNotifications(
      {
        appointmentId: result.appointment_id,
        businessId: result.business_id,
      },
      admin,
    ).catch((notifyErr) =>
      console.error("[payments/verify] Confirmation notification error:", notifyErr),
    );

    try {
      after(() => flushPendingNotificationsSafely({ limit: 10 }));
    } catch {
      void flushPendingNotificationsSafely({ limit: 10 });
    }

    return apiSuccess({
      verification: {
        outcome: result.outcome,
        appointmentId: result.appointment_id,
        paymentOrderId: result.payment_order_id,
        businessId: result.business_id,
        status: result.appointment_status,
        bookingCode: result.booking_code,
        checkinToken: result.checkin_token,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Payment verification failed.";
    if (message.includes("PAYMENT_ORDER_NOT_FOUND")) {
      return apiError("NOT_FOUND", "Payment order not found.", 404);
    }
    if (
      message.includes("INVALID_PAYMENT_SIGNATURE") ||
      message.includes("PAYMENT_ORDER_MISMATCH") ||
      message.includes("PAYMENT_NOT_CAPTURED")
    ) {
      return apiError("BAD_REQUEST", message, 400);
    }
    console.error("[payments/verify] Failed:", err);
    return apiError("INTERNAL_ERROR", "Unable to verify payment.", 500);
  }
}
