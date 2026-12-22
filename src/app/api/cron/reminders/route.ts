import type { NextRequest } from "next/server";
import { connection } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { verifyCronRequest } from "@/lib/auth/cron";
import { cleanupExpiredRateLimitsSafely } from "@/lib/auth/rate-limit";
import { expireUnpaidAppointmentsSafely } from "@/lib/payments/checkout-service";
import { asPaymentAdminBridge } from "@/lib/payments/types";
import { runAppointmentReminderJob } from "@/lib/notifications/reminders";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

async function handleRemindersCron(request: NextRequest) {
  await connection();
  const authError = verifyCronRequest(request);
  if (authError) return authError;

  try {
    const admin = asPaymentAdminBridge(createSupabaseAdminClient());
    const [summary, rateLimitBucketsPurged, expiredPaymentHoldsReleased] =
      await Promise.all([
        runAppointmentReminderJob({ processOutbox: true }),
        cleanupExpiredRateLimitsSafely(),
        expireUnpaidAppointmentsSafely(admin),
      ]);
    return apiSuccess({
      ...summary,
      rateLimitBucketsPurged,
      expiredPaymentHoldsReleased,
    });
  } catch (err) {
    console.error("[cron/reminders] Failed:", err);
    return apiError(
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
