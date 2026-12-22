import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import {
  asPaymentAdminBridge,
  isPaymentSchemaMissingError,
  type PaymentOrderRow,
} from "@/lib/payments/types";
import { isRazorpayPaymentsEnabled } from "@/schemas/server-env";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { businessId } = await context.params;
  const { supabase, membership, business, errorResponse } =
    await requireApiBusinessAccess(businessId);
  if (errorResponse || !supabase || !business || !membership) {
    return errorResponse!;
  }

  const paymentsEnabled = isRazorpayPaymentsEnabled();
  const statusFilter = request.nextUrl.searchParams.get("status") ?? "all";
  const bridge = asPaymentAdminBridge(supabase);

  const [accountRes, ordersRes, refundsRes] = await Promise.all([
    bridge
      .from("business_payment_accounts")
      .select(
        "id, business_id, provider, connection_status, razorpay_account_id, supported_currencies, is_live_mode, scopes, connected_at, revoked_at, last_error, updated_at",
      )
      .eq("business_id", business.id)
      .maybeSingle(),
    bridge
      .from("payment_orders")
      .select(
        "id, business_id, appointment_id, provider, provider_order_id, provider_payment_id, expected_amount_subunits, currency, captured_amount_subunits, captured_currency, status, refund_status, refund_amount_subunits, provider_captured_at, verified_at, refunded_at, created_at",
      )
      .eq("business_id", business.id)
      .order("created_at", { ascending: false })
      .limit(100),
    bridge
      .from("payment_refund_attempts")
      .select(
        "id, business_id, payment_order_id, appointment_id, attempt_number, provider_refund_id, intended_amount_subunits, currency, provider_refund_amount_subunits, provider_status, status, reason, requested_at, processed_at, created_at",
      )
      .eq("business_id", business.id)
      .order("created_at", { ascending: false })
      .limit(100),
  ]);

  if (
    isPaymentSchemaMissingError(accountRes.error) ||
    isPaymentSchemaMissingError(ordersRes.error) ||
    isPaymentSchemaMissingError(refundsRes.error)
  ) {
    return apiSuccess({
      paymentsEnabled,
      schemaReady: false,
      account: null,
      orders: [],
      refundAttempts: [],
      summary: {
        totalOrders: 0,
        capturedCount: 0,
        pendingCount: 0,
        failedCount: 0,
        refundAttentionCount: 0,
        capturedByCurrency: [],
      },
    });
  }

  if (accountRes.error || ordersRes.error || refundsRes.error) {
    return apiError("INTERNAL_ERROR", "Unable to load payment records.", 500);
  }

  const allOrders = (ordersRes.data ?? []) as PaymentOrderRow[];
  const capturedByCurrencyMap = new Map<string, number>();
  let capturedCount = 0;
  let pendingCount = 0;
  let failedCount = 0;
  let refundAttentionCount = 0;

  for (const o of allOrders) {
    if (o.status === "captured") {
      capturedCount += 1;
      const cur = (o.captured_currency ?? o.currency).toUpperCase();
      const netCaptured =
        Number(o.captured_amount_subunits ?? 0) -
        Number(
          o.refund_status === "refund_processed" ||
            o.refund_status === "refund_partially_processed"
            ? (o.refund_amount_subunits ?? 0)
            : 0,
        );
      capturedByCurrencyMap.set(
        cur,
        (capturedByCurrencyMap.get(cur) ?? 0) + Math.max(0, netCaptured),
      );
    } else if (o.status === "creating_order" || o.status === "created") {
      pendingCount += 1;
    } else if (
      o.status === "failed" ||
      o.status === "expired" ||
      o.status === "cancelled"
    ) {
      failedCount += 1;
    }

    if (
      o.refund_status === "refund_required" ||
      o.refund_status === "refund_failed" ||
      o.status === "amount_mismatch" ||
      o.status === "late_payment_refund_required"
    ) {
      refundAttentionCount += 1;
    }
  }

  const filteredOrders = allOrders.filter((o) => {
    if (statusFilter === "paid") return o.status === "captured";
    if (statusFilter === "pending") {
      return o.status === "creating_order" || o.status === "created";
    }
    if (statusFilter === "failed") {
      return (
        o.status === "failed" ||
        o.status === "expired" ||
        o.status === "amount_mismatch" ||
        o.status === "late_payment_refund_required"
      );
    }
    return true;
  });

  const isOwner = membership.role === "owner";

  return apiSuccess({
    paymentsEnabled,
    schemaReady: true,
    account: isOwner ? (accountRes.data ?? null) : null,
    orders: filteredOrders,
    refundAttempts: refundsRes.data ?? [],
    summary: {
      totalOrders: allOrders.length,
      capturedCount,
      pendingCount,
      failedCount,
      refundAttentionCount,
      capturedByCurrency: isOwner
        ? Array.from(capturedByCurrencyMap.entries()).map(([currency, amountSubunits]) => ({
            currency,
            amountSubunits,
          }))
        : [],
    },
  });
}
