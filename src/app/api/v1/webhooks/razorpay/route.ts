import type { NextRequest } from "next/server";
import { after } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { flushPendingNotificationsSafely } from "@/lib/notifications/booking-events";
import { asPaymentAdminBridge } from "@/lib/payments/types";
import { processRazorpayWebhook } from "@/lib/payments/webhook-service";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { ensureRazorpayPaymentsEnabledResponse } from "@/app/api/v1/payments/feature";

export async function POST(request: NextRequest) {
  const disabledRes = ensureRazorpayPaymentsEnabledResponse();
  if (disabledRes) return disabledRes;

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return apiPrivateError("BAD_REQUEST", "Unable to read raw webhook payload.", 400);
  }

  if (!rawBody) {
    return apiPrivateError("BAD_REQUEST", "Empty webhook body.", 400);
  }

  const signatureHeader = request.headers.get("x-razorpay-signature");
  const eventIdHeader = request.headers.get("x-razorpay-event-id");

  try {
    const admin = asPaymentAdminBridge(createSupabaseAdminClient());
    const result = await processRazorpayWebhook({
      rawBody,
      signatureHeader,
      eventIdHeader,
      adminClient: admin,
    });

    if (result.httpStatus === 401) {
      return apiPrivateError("UNAUTHORIZED", "Invalid Razorpay webhook signature.", 401);
    }
    if (result.httpStatus === 400) {
      return apiPrivateError(
        "BAD_REQUEST",
        `Invalid webhook request (${result.outcome}).`,
        400,
      );
    }
    if (result.httpStatus === 409) {
      return apiPrivateError(
        "POLICY_VIOLATION",
        "Webhook event ID conflict with differing payload digest.",
        409,
      );
    }

    if (result.httpStatus === 200 && result.outcome === "processed") {
      try {
        after(() => flushPendingNotificationsSafely({ limit: 10 }));
      } catch {
        void flushPendingNotificationsSafely({ limit: 10 });
      }
    }

    return apiPrivateSuccess(
      { outcome: result.outcome, deduplicated: Boolean(result.deduplicated) },
      result.httpStatus,
    );
  } catch (err) {
    console.error("[webhooks/razorpay] Processing failed:", err);
    return apiPrivateError("INTERNAL_ERROR", "Webhook processing failed.", 500);
  }
}
