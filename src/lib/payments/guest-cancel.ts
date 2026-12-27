import type { NextRequest } from "next/server";
import { isHttpsRequest } from "@/lib/security/headers";
import {
  verifySignedGuestCancelCapability,
  type SignedGuestCancelPayload,
} from "@/lib/payments/crypto";

export const GUEST_CANCEL_COOKIE_NAME = "slotwise_rzp_guest_cancel";
export const GUEST_CANCEL_COOKIE_PATH = "/api/v1/payments/cancel";
const MAX_GUEST_CANCEL_COOKIE_TOKENS = 4;

export function parseGuestCancelCookieTokens(
  cookieValue: string | undefined | null,
): string[] {
  if (!cookieValue) return [];
  return cookieValue
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part.length <= 2048);
}

export function findMatchingGuestCancelTokens(
  tokens: string[],
  secret: string,
  expected: {
    appointmentId: string;
    providerOrderId: string;
    businessId?: string;
    paymentOrderId?: string;
    nowMs?: number;
  },
): Array<{ token: string; payload: SignedGuestCancelPayload }> {
  const matches: Array<{ token: string; payload: SignedGuestCancelPayload }> =
    [];
  for (const token of tokens) {
    try {
      const payload = verifySignedGuestCancelCapability(token, secret, expected);
      matches.push({ token, payload });
    } catch {
      // Ignore malformed, expired, or non-matching capabilities
    }
  }
  return matches;
}

export function upsertGuestCancelCookieTokens(
  existingCookieValue: string | undefined | null,
  newToken: string,
  secret: string,
  identity: { appointmentId: string; paymentOrderId: string },
  nowMs: number = Date.now(),
): string {
  const existing = parseGuestCancelCookieTokens(existingCookieValue);
  const kept: string[] = [];

  for (const token of existing) {
    try {
      const parsed = verifySignedGuestCancelCapability(token, secret, {
        nowMs,
      });
      if (
        parsed.appointmentId === identity.appointmentId ||
        parsed.paymentOrderId === identity.paymentOrderId
      ) {
        continue;
      }
      kept.push(token);
    } catch {
      // Drop expired or invalid entries
    }
  }

  kept.push(newToken);
  return kept.slice(-MAX_GUEST_CANCEL_COOKIE_TOKENS).join(",");
}

export function removeGuestCancelCookieTokens(
  existingCookieValue: string | undefined | null,
  secret: string,
  identity: { appointmentId: string; providerOrderId: string },
  nowMs: number = Date.now(),
): { value: string | null; maxAge: number } {
  const existing = parseGuestCancelCookieTokens(existingCookieValue);
  const remaining: string[] = [];
  let maxExpMs = nowMs;

  for (const token of existing) {
    try {
      const parsed = verifySignedGuestCancelCapability(token, secret, {
        nowMs,
      });
      if (
        parsed.appointmentId === identity.appointmentId &&
        parsed.providerOrderId === identity.providerOrderId
      ) {
        continue;
      }
      remaining.push(token);
      if (parsed.exp > maxExpMs) {
        maxExpMs = parsed.exp;
      }
    } catch {
      // Drop expired or invalid entries
    }
  }

  if (remaining.length === 0) {
    return { value: null, maxAge: 0 };
  }

  return {
    value: remaining.slice(-MAX_GUEST_CANCEL_COOKIE_TOKENS).join(","),
    maxAge: Math.max(1, Math.ceil((maxExpMs - nowMs) / 1000)),
  };
}

export function buildGuestCancelCookieOptions(
  request: Pick<NextRequest, "nextUrl" | "headers">,
  maxAgeSeconds: number,
) {
  return {
    name: GUEST_CANCEL_COOKIE_NAME,
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isHttpsRequest(request) || process.env.NODE_ENV === "production",
    path: GUEST_CANCEL_COOKIE_PATH,
    maxAge: maxAgeSeconds,
  };
}
