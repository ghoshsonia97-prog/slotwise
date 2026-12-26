import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import {
  enforceRateLimits,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import { cancelPendingSubscriptionInvoice } from "@/lib/subscriptions/lifecycle";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { uuidSchema } from "@/schemas/common";
import { cancelSubscriptionInvoiceSchema } from "@/schemas/subscription";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ businessId: string; invoiceId: string }> },
) {
  const { businessId, invoiceId } = await context.params;
  const { user, business, errorResponse } = await requireApiBusinessAccess(
    businessId,
    { requireOwner: true },
  );
  if (errorResponse || !user || !business) {
    return errorResponse!;
  }

  const parsedInvoiceId = uuidSchema.safeParse(invoiceId);
  if (!parsedInvoiceId.success) {
    return apiPrivateError("BAD_REQUEST", "Invalid invoice identifier.", 400);
  }

  const admin = createSupabaseAdminClient();
  const { ipHash, errorResponse: ipErr } = resolveRequiredClientIp(
    request.headers,
  );
  if (ipErr || !ipHash) {
    ipErr?.headers.set("Cache-Control", "private, no-store");
    return ipErr!;
  }

  const limit = await enforceRateLimits(
    [
      {
        bucketKey: `sub-inv-cancel:biz-10m:${business.id}:${ipHash}`,
        maxHits: 12,
        windowSeconds: 600,
        message: "Too many invoice updates. Please wait briefly.",
      },
    ],
    { adminClient: admin },
  );
  if (!limit.allowed && limit.response) {
    limit.response.headers.set("Cache-Control", "private, no-store");
    return limit.response;
  }

  let body: unknown = {};
  try {
    const text = await request.text();
    if (text.trim().length > 0) body = JSON.parse(text);
  } catch {
    return apiPrivateError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = cancelSubscriptionInvoiceSchema.safeParse(body);
  if (!parsed.success) {
    return apiPrivateError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Invalid invoice cancellation request.",
      400,
    );
  }

  try {
    const result = await cancelPendingSubscriptionInvoice(admin, {
      businessId: business.id,
      invoiceId: parsedInvoiceId.data,
      actorId: user.id,
      reason: parsed.data.reason,
    });
    return apiPrivateSuccess(result);
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Unable to cancel subscription invoice.";
    if (msg.includes("FORBIDDEN")) {
      return apiPrivateError(
        "FORBIDDEN",
        "Only the business owner can cancel pending subscription requests.",
        403,
      );
    }
    if (msg.includes("INVOICE_NOT_FOUND")) {
      return apiPrivateError("NOT_FOUND", "Subscription invoice not found.", 404);
    }
    if (
      msg.includes("INVOICE_INELIGIBLE") ||
      msg.includes("INVOICE_HAS_ACTIVE_PAYMENT") ||
      msg.includes("INVOICE_STATE_CHANGED")
    ) {
      return apiPrivateError(
        "POLICY_VIOLATION",
        msg.replace(/^INVOICE_[A-Z_]+:\s*/, ""),
        409,
      );
    }
    console.error("[subscription/invoices/cancel] Failed:", err);
    return apiPrivateError(
      "INTERNAL_ERROR",
      "Unable to cancel pending subscription request.",
      500,
    );
  }
}
