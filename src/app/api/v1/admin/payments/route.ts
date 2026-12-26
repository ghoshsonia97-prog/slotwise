import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiPlatformAdmin } from "@/lib/auth/guards";
import {
  asPaymentAdminBridge,
  isPaymentSchemaMissingError,
} from "@/lib/payments/types";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { isRazorpayPaymentsEnabled } from "@/schemas/server-env";

export async function GET() {
  const { user, errorResponse } = await requireApiPlatformAdmin();
  if (errorResponse || !user) {
    return errorResponse!;
  }

  const paymentsEnabled = isRazorpayPaymentsEnabled();
  // Use the server-only admin bridge strictly after platform-admin authorization
  // succeeds so payment_orders.failure_reason remains ungranted to authenticated users.
  const adminBridge = asPaymentAdminBridge(createSupabaseAdminClient());

  const [accountsRes, attentionOrdersRes, refundAttemptsRes, webhookEventsRes] =
    await Promise.all([
      adminBridge
        .from("business_payment_accounts")
        .select(
          "id, business_id, provider, connection_status, razorpay_account_id, supported_currencies, is_live_mode, connected_at, revoked_at, last_error, updated_at",
        )
        .order("updated_at", { ascending: false })
        .limit(100),
      adminBridge
        .from("payment_orders")
        .select(
          "id, business_id, appointment_id, provider_order_id, provider_payment_id, expected_amount_subunits, captured_amount_subunits, currency, status, refund_status, refund_amount_subunits, failure_reason, created_at",
        )
        .or(
          "status.in.(failed,amount_mismatch,late_payment_refund_required),refund_status.in.(refund_required,refund_requested,refund_pending,refund_failed)",
        )
        .order("created_at", { ascending: false })
        .limit(100),
      adminBridge
        .from("payment_refund_attempts")
        .select(
          "id, business_id, payment_order_id, appointment_id, attempt_number, provider_refund_id, intended_amount_subunits, currency, provider_refund_amount_subunits, provider_status, status, reason, requested_at, processed_at",
        )
        .in("status", [
          "refund_requested",
          "refund_pending",
          "refund_failed",
          "refund_processed",
        ])
        .order("created_at", { ascending: false })
        .limit(50),
      adminBridge
        .from("payment_webhook_events")
        .select(
          "id, provider, event_id, event_type, razorpay_account_id, processing_status, attempt_count, error_message, received_at, processed_at",
        )
        .order("received_at", { ascending: false })
        .limit(50),
    ]);

  if (
    isPaymentSchemaMissingError(accountsRes.error) ||
    isPaymentSchemaMissingError(attentionOrdersRes.error) ||
    isPaymentSchemaMissingError(refundAttemptsRes.error) ||
    isPaymentSchemaMissingError(webhookEventsRes.error)
  ) {
    return apiPrivateSuccess({
      paymentsEnabled,
      schemaReady: false,
      accounts: [],
      attentionOrders: [],
      refundAttempts: [],
      webhookEvents: [],
    });
  }

  if (
    accountsRes.error ||
    attentionOrdersRes.error ||
    refundAttemptsRes.error ||
    webhookEventsRes.error
  ) {
    return apiPrivateError(
      "INTERNAL_ERROR",
      "Unable to load platform payment telemetry.",
      500,
    );
  }

  return apiPrivateSuccess({
    paymentsEnabled,
    schemaReady: true,
    accounts: accountsRes.data ?? [],
    attentionOrders: attentionOrdersRes.data ?? [],
    refundAttempts: refundAttemptsRes.data ?? [],
    webhookEvents: webhookEventsRes.data ?? [],
  });
}
