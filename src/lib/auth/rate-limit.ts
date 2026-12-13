import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { apiError } from "@/lib/api-response";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Database } from "@/types/database";

export interface RateLimitRule {
  bucketKey: string;
  maxHits: number;
  windowSeconds: number;
  message?: string;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  response?: NextResponse;
}

export interface TrustedClientIpResult {
  ip: string | null;
  ipHash: string | null;
  errorResponse?: NextResponse;
}

let warnedMissingRateLimitRpc = false;
let warnedUntrustedProxy = false;

function normalizeCandidateIp(raw: string): string | null {
  let candidate = raw.trim();
  if (!candidate) return null;

  if (candidate.startsWith("[") && candidate.includes("]")) {
    const endBracket = candidate.indexOf("]");
    candidate = candidate.slice(1, endBracket);
  }

  if (candidate.toLowerCase().startsWith("::ffff:")) {
    const ipv4Part = candidate.slice(7);
    if (isIP(ipv4Part) === 4) {
      candidate = ipv4Part;
    }
  }

  return isIP(candidate) !== 0 ? candidate : null;
}

function parseForwardedList(headerValue: string | null): string[] {
  if (!headerValue) return [];
  return headerValue
    .split(",")
    .map((part) => normalizeCandidateIp(part))
    .filter((ip): ip is string => Boolean(ip));
}

/**
 * Extracts client IP strictly from proxy headers trusted for the active runtime.
 * Never trusts raw client-spoofable x-forwarded-for in unconfigured production.
 */
export function extractTrustedClientIp(
  headers: Pick<Headers, "get">,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const isVercel = env.VERCEL === "1";
  const trustProxy =
    env.TRUST_PROXY_HEADERS === "1" || env.TRUST_PROXY_HEADERS === "true";
  const isDev = env.NODE_ENV !== "production";

  if (isVercel) {
    const vercelForwarded = parseForwardedList(
      headers.get("x-vercel-forwarded-for"),
    );
    if (vercelForwarded.length > 0) {
      return vercelForwarded[0];
    }
    const realIp = normalizeCandidateIp(headers.get("x-real-ip") ?? "");
    return realIp;
  }

  if (trustProxy || isDev) {
    // Proxy contract for TRUST_PROXY_HEADERS=1:
    // The immediate trusted reverse proxy must append the true peer IP to
    // x-forwarded-for (or strip/sanitize client-supplied values), making the
    // rightmost entry unspoofable, and the origin must not be reachable directly
    // bypassing that proxy. Fall back to x-real-ip only when x-forwarded-for
    // is absent (e.g., single-hop Nginx setting X-Real-IP only).
    const forwarded = parseForwardedList(headers.get("x-forwarded-for"));
    if (forwarded.length > 0) {
      return forwarded[forwarded.length - 1];
    }
    const realIp = normalizeCandidateIp(headers.get("x-real-ip") ?? "");
    if (realIp) {
      return realIp;
    }
    return isDev ? "127.0.0.1" : null;
  }

  if (!warnedUntrustedProxy) {
    warnedUntrustedProxy = true;
    console.warn(
      "[rate-limit] Neither VERCEL=1 nor TRUST_PROXY_HEADERS=1 is set in production; ignoring untrusted forwarded IP headers.",
    );
  }
  return null;
}

export function hashRateLimitValue(value: string): string {
  return createHash("sha256")
    .update(value.trim().toLowerCase())
    .digest("hex")
    .slice(0, 32);
}

export function createRateLimitResponse(
  message: string,
  retryAfterSeconds: number,
): NextResponse {
  const safeRetryAfter = Math.max(1, Math.ceil(retryAfterSeconds));
  const response = apiError("RATE_LIMITED", message, 429, {
    retryAfterSeconds: safeRetryAfter,
  });
  response.headers.set("Retry-After", String(safeRetryAfter));
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export function createRateLimitUnavailableResponse(): NextResponse {
  const response = apiError(
    "INTERNAL_ERROR",
    "Rate-limit verification is temporarily unavailable. Please try again shortly.",
    503,
  );
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/**
 * Resolves a trusted client IP for mandatory IP rate limiting.
 * Fails closed with HTTP 503 whenever a trusted IP cannot be established in production.
 */
export function resolveRequiredClientIp(
  headers: Pick<Headers, "get">,
  env: NodeJS.ProcessEnv = process.env,
): TrustedClientIpResult {
  const ip = extractTrustedClientIp(headers, env);
  if (!ip) {
    return {
      ip: null,
      ipHash: null,
      errorResponse: createRateLimitUnavailableResponse(),
    };
  }
  return {
    ip,
    ipHash: hashRateLimitValue(ip),
  };
}

export async function enforceRateLimits(
  rules: RateLimitRule[],
  options?: {
    adminClient?: SupabaseClient<Database>;
    defaultMessage?: string;
    env?: NodeJS.ProcessEnv;
  },
): Promise<RateLimitResult> {
  if (rules.length === 0) {
    return { allowed: true, retryAfterSeconds: 0 };
  }

  const admin = options?.adminClient ?? createSupabaseAdminClient();
  const env = options?.env ?? process.env;
  const isProduction = env.NODE_ENV === "production";
  const defaultMessage =
    options?.defaultMessage ??
    "Too many requests. Please wait a moment and try again.";

  for (const rule of rules) {
    const { data, error } = await admin.rpc("check_rate_limit", {
      p_bucket_key: rule.bucketKey,
      p_max_hits: rule.maxHits,
      p_window_seconds: rule.windowSeconds,
    });

    if (error) {
      if (
        !isProduction &&
        (error.code === "PGRST202" || error.code === "42883")
      ) {
        if (!warnedMissingRateLimitRpc) {
          warnedMissingRateLimitRpc = true;
          console.warn(
            "[rate-limit] public.check_rate_limit RPC unavailable in non-production; apply Migration 13 to enforce DB rate limits.",
          );
        }
        return { allowed: true, retryAfterSeconds: 0 };
      }

      console.error("[rate-limit] check_rate_limit RPC failed:", error.code ?? error.message);
      return {
        allowed: false,
        retryAfterSeconds: 60,
        response: createRateLimitUnavailableResponse(),
      };
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (
      !row ||
      typeof row !== "object" ||
      typeof row.allowed !== "boolean"
    ) {
      console.error("[rate-limit] Malformed check_rate_limit RPC response.");
      return {
        allowed: false,
        retryAfterSeconds: 60,
        response: createRateLimitUnavailableResponse(),
      };
    }

    if (!row.allowed) {
      const retryAfterSeconds = Math.max(1, Number(row.retry_after_seconds ?? 60));
      const message = rule.message ?? defaultMessage;
      return {
        allowed: false,
        retryAfterSeconds,
        response: createRateLimitResponse(message, retryAfterSeconds),
      };
    }
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

export async function cleanupExpiredRateLimitsSafely(
  adminClient?: SupabaseClient<Database>,
): Promise<number> {
  const admin = adminClient ?? createSupabaseAdminClient();
  const { data, error } = await admin.rpc("cleanup_expired_rate_limits", {
    p_limit: 5000,
  });

  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") {
      return 0;
    }
    console.error("[rate-limit] cleanup_expired_rate_limits failed:", error);
    return 0;
  }

  return typeof data === "number" ? data : 0;
}
