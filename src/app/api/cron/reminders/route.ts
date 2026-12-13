import type { NextRequest } from "next/server";
import { connection } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { verifyCronRequest } from "@/lib/auth/cron";
import { runAppointmentReminderJob } from "@/lib/notifications/reminders";

async function handleRemindersCron(request: NextRequest) {
  await connection();
  const authError = verifyCronRequest(request);
  if (authError) return authError;

  try {
    const summary = await runAppointmentReminderJob({ processOutbox: true });
    return apiSuccess(summary);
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
