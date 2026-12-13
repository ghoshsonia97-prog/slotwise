import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { apiError } from "@/lib/api-response";

export function verifyCronRequest(request: NextRequest) {
  const configuredSecret = process.env.CRON_SECRET?.trim();
  if (!configuredSecret) {
    return apiError(
      "INTERNAL_ERROR",
      "CRON_SECRET is not configured on the server.",
      503,
    );
  }

  const authHeader = request.headers.get("authorization") ?? "";
  const prefix = "Bearer ";
  if (!authHeader.startsWith(prefix)) {
    return apiError("UNAUTHORIZED", "Missing cron authorization token.", 401);
  }

  const provided = authHeader.slice(prefix.length).trim();
  const a = Buffer.from(configuredSecret, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return apiError("UNAUTHORIZED", "Invalid cron authorization token.", 401);
  }

  return null;
}
