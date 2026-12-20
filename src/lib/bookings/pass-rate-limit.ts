import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import {
  createRateLimitUnavailableResponse,
  enforceRateLimits,
  resolveRequiredClientIp,
  type RateLimitRule,
} from "@/lib/auth/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Database } from "@/types/database";

export const BOOKING_PASS_TOKEN_REGEX = /^[a-f0-9]{32,64}$/i;
export const BOOKING_PASS_RATE_LIMIT_MAX_HITS = 30;
export const BOOKING_PASS_RATE_LIMIT_WINDOW_SECONDS = 60;

export function isValidBookingPassToken(token: string): boolean {
  return BOOKING_PASS_TOKEN_REGEX.test(token);
}

export function isBookingPassPath(pathname: string): boolean {
  return pathname === "/bookings" || pathname.startsWith("/bookings/");
}

export function extractBookingPassTokenFromPath(pathname: string): string | null {
  if (!pathname.startsWith("/bookings/")) {
    return null;
  }
  const remainder = pathname.slice("/bookings/".length);
  if (!remainder || remainder.includes("/")) {
    return null;
  }
  return remainder;
}

export function buildBookingPassIpRule(ipHash: string): RateLimitRule {
  return {
    bucketKey: `pass:ip-1m:${ipHash}`,
    maxHits: BOOKING_PASS_RATE_LIMIT_MAX_HITS,
    windowSeconds: BOOKING_PASS_RATE_LIMIT_WINDOW_SECONDS,
    message:
      "Too many booking pass requests. Please wait a moment and try again.",
  };
}

function prefersHtmlResponse(headers: Pick<Headers, "get">): boolean {
  if (headers.get("rsc") === "1") {
    return false;
  }
  const accept = (headers.get("accept") ?? "").toLowerCase();
  if (accept.includes("application/json")) {
    return false;
  }
  return accept.includes("text/html");
}

function buildSafeSsrErrorHtml(status: 429 | 503): string {
  const title =
    status === 429 ? "Too Many Requests" : "Service Temporarily Unavailable";
  const heading =
    status === 429
      ? "Too many booking pass requests"
      : "Booking pass temporarily unavailable";
  const body =
    status === 429
      ? "Please wait a moment before requesting this booking pass again."
      : "Booking pass verification is temporarily unavailable. Please try again shortly.";

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title} | Slotwise</title>
  </head>
  <body style="margin:0;font-family:system-ui,-apple-system,sans-serif;background:#FAFAF9;color:#0F172A;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px;">
    <main style="max-width:440px;width:100%;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:12px;padding:24px;">
      <h1 style="margin:0 0 8px;font-size:18px;font-weight:600;">${heading}</h1>
      <p style="margin:0;font-size:14px;line-height:1.5;color:#475569;">${body}</p>
    </main>
  </body>
</html>`;
}

function formatBookingPassSsrResponse(
  sourceResponse: NextResponse,
  requestHeaders: Pick<Headers, "get">,
): NextResponse {
  if (!prefersHtmlResponse(requestHeaders)) {
    return sourceResponse;
  }

  const status: 429 | 503 = sourceResponse.status === 429 ? 429 : 503;
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });

  const retryAfter = sourceResponse.headers.get("Retry-After");
  if (status === 429 && retryAfter) {
    headers.set("Retry-After", retryAfter);
  }

  return new NextResponse(buildSafeSsrErrorHtml(status), {
    status,
    headers,
  });
}

export async function enforceBookingPassPageRateLimit(
  requestHeaders: Pick<Headers, "get">,
  options?: {
    adminClient?: SupabaseClient<Database>;
    env?: NodeJS.ProcessEnv;
  },
): Promise<NextResponse | null> {
  const env = options?.env ?? process.env;
  const { ipHash, errorResponse: ipErrorResponse } = resolveRequiredClientIp(
    requestHeaders,
    env,
  );

  if (ipErrorResponse || !ipHash) {
    return formatBookingPassSsrResponse(
      ipErrorResponse ?? createRateLimitUnavailableResponse(),
      requestHeaders,
    );
  }

  let adminClient: SupabaseClient<Database>;
  try {
    adminClient = options?.adminClient ?? createSupabaseAdminClient();
  } catch (err) {
    console.error(
      "[pass-ssr] Admin client unavailable for rate limit check:",
      err instanceof Error ? err.message : "unknown error",
    );
    return formatBookingPassSsrResponse(
      createRateLimitUnavailableResponse(),
      requestHeaders,
    );
  }

  const result = await enforceRateLimits([buildBookingPassIpRule(ipHash)], {
    adminClient,
    env,
  });

  if (!result.allowed && result.response) {
    return formatBookingPassSsrResponse(result.response, requestHeaders);
  }

  return null;
}
