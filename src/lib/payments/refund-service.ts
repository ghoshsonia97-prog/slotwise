import { getValidMerchantCredentials } from "@/lib/payments/oauth-service";
import {
  createMerchantRefund,
  fetchPaymentRefunds,
} from "@/lib/payments/razorpay-partner";
import type {
  ClaimRefundRow,
  PaymentAdminBridge,
} from "@/lib/payments/types";

export async function initiateBusinessOrderRefund(
  params: {
    businessId: string;
    paymentOrderId: string;
    actorId: string;
    reason: string;
    amountSubunits?: number;
  },
  adminClient: PaymentAdminBridge,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  outcome: string;
  refundAttemptId: string | null;
  providerRefundId: string | null;
  amountSubunits: number | null;
  currency: string;
}> {
  const { data: orderCheck, error: orderCheckErr } = await adminClient
    .from("payment_orders")
    .select("id, business_id")
    .eq("id", params.paymentOrderId)
    .eq("business_id", params.businessId)
    .maybeSingle();

  if (orderCheckErr || !orderCheck) {
    throw new Error("PAYMENT_ORDER_NOT_FOUND: Payment order not found for business.");
  }

  const { data: claimRows, error: claimErr } = await adminClient.rpc(
    "claim_payment_refund",
    {
      p_payment_order_id: params.paymentOrderId,
      p_reason: params.reason,
      p_requested_by: params.actorId,
      p_refund_amount_subunits: params.amountSubunits ?? null,
    },
  );

  if (claimErr) {
    throw new Error(claimErr.message);
  }

  const claim = (
    Array.isArray(claimRows) ? claimRows[0] : claimRows
  ) as ClaimRefundRow | undefined;
  if (!claim) {
    throw new Error("Unable to claim refund attempt.");
  }

  if (claim.requires_provider_reconciliation && claim.provider_payment_id && claim.refund_attempt_id) {
    const { accessToken } = await getValidMerchantCredentials(
      { businessId: params.businessId, paymentAccountId: claim.payment_account_id },
      adminClient,
      fetchImpl,
    );
    const list = await fetchPaymentRefunds(
      { accessToken, paymentId: claim.provider_payment_id },
      fetchImpl,
    );
    const matched = list.items.find(
      (r) =>
        r.notes?.refundIdempotencyKey === claim.refund_idempotency_key ||
        (claim.provider_refund_id && r.id === claim.provider_refund_id),
    );
    if (matched) {
      await adminClient.rpc("record_payment_refund_outcome", {
        p_payment_order_id: params.paymentOrderId,
        p_refund_attempt_id: claim.refund_attempt_id,
        p_provider_payment_id: claim.provider_payment_id,
        p_provider_refund_id: matched.id,
        p_provider_status: matched.status,
        p_refund_amount_subunits: Number(matched.amount),
        p_refund_currency: String(matched.currency).toUpperCase(),
        p_failure_reason:
          matched.status === "failed" ? "Provider refund failed" : null,
        p_provider_event_at: matched.created_at
          ? new Date(matched.created_at * 1000).toISOString()
          : null,
      });
      return {
        outcome: `reconciled_${matched.status}`,
        refundAttemptId: claim.refund_attempt_id,
        providerRefundId: matched.id,
        amountSubunits: Number(matched.amount),
        currency: String(matched.currency).toUpperCase(),
      };
    }

    return {
      outcome: "reconcile_pending_provider",
      refundAttemptId: claim.refund_attempt_id,
      providerRefundId: claim.provider_refund_id,
      amountSubunits: claim.intended_amount_subunits,
      currency: claim.currency,
    };
  }

  if (!claim.claimed || !claim.refund_attempt_id || !claim.provider_payment_id || !claim.intended_amount_subunits || !claim.refund_idempotency_key) {
    return {
      outcome: claim.claim_outcome,
      refundAttemptId: claim.refund_attempt_id,
      providerRefundId: claim.provider_refund_id,
      amountSubunits: claim.intended_amount_subunits,
      currency: claim.currency,
    };
  }

  const { accessToken } = await getValidMerchantCredentials(
    { businessId: params.businessId, paymentAccountId: claim.payment_account_id },
    adminClient,
    fetchImpl,
  );

  try {
    const rzpRefund = await createMerchantRefund(
      {
        accessToken,
        paymentId: claim.provider_payment_id,
        amountSubunits: Number(claim.intended_amount_subunits),
        idempotencyKey: claim.refund_idempotency_key,
        notes: {
          paymentOrderId: params.paymentOrderId,
          refundAttemptId: claim.refund_attempt_id,
          refundIdempotencyKey: claim.refund_idempotency_key,
        },
      },
      fetchImpl,
    );

    const providerStatus =
      rzpRefund.status === "processed"
        ? "processed"
        : rzpRefund.status === "failed"
          ? "failed"
          : "pending";

    await adminClient.rpc("record_payment_refund_outcome", {
      p_payment_order_id: params.paymentOrderId,
      p_refund_attempt_id: claim.refund_attempt_id,
      p_provider_payment_id: claim.provider_payment_id,
      p_provider_refund_id: rzpRefund.id,
      p_provider_status: providerStatus,
      p_refund_amount_subunits: Number(rzpRefund.amount),
      p_refund_currency: String(rzpRefund.currency).toUpperCase(),
      p_failure_reason:
        providerStatus === "failed" ? "Razorpay rejected refund" : null,
      p_provider_event_at: rzpRefund.created_at
        ? new Date(rzpRefund.created_at * 1000).toISOString()
        : null,
    });

    return {
      outcome: providerStatus,
      refundAttemptId: claim.refund_attempt_id,
      providerRefundId: rzpRefund.id,
      amountSubunits: Number(rzpRefund.amount),
      currency: String(rzpRefund.currency).toUpperCase(),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Refund provider request error";
    await adminClient.from("audit_logs").insert({
      business_id: params.businessId,
      actor_id: params.actorId,
      action: "payment.refund_provider_error",
      target_type: "payment_refund_attempt",
      target_id: claim.refund_attempt_id,
      metadata: {
        paymentOrderId: params.paymentOrderId,
        error: message.slice(0, 300),
      },
    });
    throw err;
  }
}
