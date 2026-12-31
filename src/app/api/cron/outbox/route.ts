import type { NextRequest } from "next/server";
import { connection } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { verifyCronRequest } from "@/lib/auth/cron";
import { cleanupExpiredRateLimitsSafely } from "@/lib/auth/rate-limit";
import { processNotificationOutbox } from "@/lib/notifications/outbox";

async function handleOutboxCron(request: NextRequest) {
  await connection();
  const authError = verifyCronRequest(request);
  if (authError) return authError;

  try {
    const [summary, rateLimitBucketsPurged] = await Promise.all([
      processNotificationOutbox({ limit: 50 }),
      cleanupExpiredRateLimitsSafely(),
    ]);
    return apiPrivateSuccess({ ...summary, rateLimitBucketsPurged });
  } catch (err) {
    console.error("[cron/outbox] Failed:", err);
    return apiPrivateError("INTERNAL_ERROR", "Failed to flush email outbox.", 500);
  }
}

export async function GET(request: NextRequest) {
  return handleOutboxCron(request);
}

export async function POST(request: NextRequest) {
  return handleOutboxCron(request);
}
