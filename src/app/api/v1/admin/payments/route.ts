import { apiError, apiSuccess } from "@/lib/api-response";
import { requireApiPlatformAdmin } from "@/lib/auth/guards";
import {
  asPaymentAdminBridge,
  isPaymentSchemaMissingError,
} from "@/lib/payments/types";
import { isRazorpayPaymentsEnabled } from "@/schemas/server-env";

export async function GET() {
  const { supabase, errorResponse } = await requireApiPlatformAdmin();
  if (errorResponse || !supabase) {
    return errorResponse!;
  }

  const paymentsEnabled = isRazorpayPaymentsEnabled();
  const bridge = asPaymentAdminBridge(supabase);

  const [accountsRes, attentionOrdersRes, failedRefundsRes] = await Promise.all([
    bridge
      .from("business_payment_accounts")
      .select(
        "id, business_id, provider, connection_status, razorpay_account_id, supported_currencies, is_live_mode, connected_at, revoked_at, last_error, updated_at",
      )
      .order("updated_at", { ascending: false })
      .limit(100),
    bridge
      .from("payment_orders")
      .select(
        "id, business_id, appointment_id, provider_order_id, provider_payment_id, expected_amount_subunits, captured_amount_subunits, currency, status, refund_status, refund_amount_subunits, failure_reason, created_at",
      )
      .or(
        "status.in.(failed,amount_mismatch,late_payment_refund_required),refund_status.in.(refund_required,refund_requested,refund_pending,refund_failed)",
      )
      .order("created_at", { ascending: false })
      .limit(100),
    bridge
      .from("payment_refund_attempts")
      .select(
        "id, business_id, payment_order_id, appointment_id, attempt_number, provider_refund_id, intended_amount_subunits, currency, status, failure_reason, requested_at, processed_at",
      )
      .in("status", ["refund_required", "refund_requested", "refund_pending", "refund_failed"])
      .order("created_at", { ascending: false })
      .limit(100),
  ]);

  if (
    isPaymentSchemaMissingError(accountsRes.error) ||
    isPaymentSchemaMissingError(attentionOrdersRes.error) ||
    isPaymentSchemaMissingError(failedRefundsRes.error)
  ) {
    return apiSuccess({
      paymentsEnabled,
      schemaReady: false,
      accounts: [],
      attentionOrders: [],
      refundAttempts: [],
    });
  }

  if (
    accountsRes.error ||
    attentionOrdersRes.error ||
    failedRefundsRes.error
  ) {
    return apiError(
      "INTERNAL_ERROR",
      "Unable to load platform payment telemetry.",
      500,
    );
  }

  return apiSuccess({
    paymentsEnabled,
    schemaReady: true,
    accounts: accountsRes.data ?? [],
    attentionOrders: attentionOrdersRes.data ?? [],
    refundAttempts: failedRefundsRes.data ?? [],
  });
}
