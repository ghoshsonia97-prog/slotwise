import type { NextRequest } from "next/server";
import { connection } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { verifyCronRequest } from "@/lib/auth/cron";
import { cleanupExpiredRateLimitsSafely } from "@/lib/auth/rate-limit";
import { expireUnpaidAppointmentsSafely } from "@/lib/payments/checkout-service";
import { asPaymentAdminBridge } from "@/lib/payments/types";
import { expireBusinessSubscriptionsSafely } from "@/lib/subscriptions/lifecycle";
import { runAppointmentReminderJob } from "@/lib/notifications/reminders";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

async function handleRemindersCron(request: NextRequest) {
  await connection();
  const authError = verifyCronRequest(request);
  if (authError) return authError;

  try {
    const rawAdmin = createSupabaseAdminClient();
    const admin = asPaymentAdminBridge(rawAdmin);
    const [
      summary,
      rateLimitBucketsPurged,
      expiredPaymentHoldsReleased,
      expiredSubscriptionsUpdated,
    ] = await Promise.all([
      runAppointmentReminderJob({ processOutbox: true }),
      cleanupExpiredRateLimitsSafely(),
      expireUnpaidAppointmentsSafely(admin),
      expireBusinessSubscriptionsSafely(rawAdmin),
    ]);
    return apiPrivateSuccess({
      ...summary,
      rateLimitBucketsPurged,
      expiredPaymentHoldsReleased,
      expiredSubscriptionsUpdated,
    });
  } catch (err) {
    console.error("[cron/reminders] Failed:", err);
    return apiPrivateError(
      "INTERNAL_ERROR",
      "Failed to execute appointment reminder job.",
      500,
    );
  }
}

export async function GET(request: NextRequest) {
  return handleRemindersCron(request);
}

export async function POST(request: NextRequest) {
  return handleRemindersCron(request);
}
