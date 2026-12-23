import type { SupabaseClient } from "@supabase/supabase-js";
import {
  enqueuePaidBookingConfirmedNotifications,
  enqueuePaymentFailureAlert,
  enqueueRefundNotification,
} from "@/lib/notifications/booking-events";
import {
  computeSha256Hex,
  verifyRazorpayWebhookSignature,
} from "@/lib/payments/crypto";
import type {
  BeginWebhookEventRow,
  ConfirmPaidAppointmentRow,
  PaymentAdminBridge,
} from "@/lib/payments/types";
import { getRazorpayPartnerConfig } from "@/schemas/server-env";
import type { Database } from "@/types/database";

interface RazorpayWebhookEnvelope {
  entity?: string;
  account_id?: string;
  event?: string;
  created_at?: number;
  payload?: {
    payment?: {
      entity?: {
        id?: string;
        order_id?: string | null;
        amount?: number;
        currency?: string;
        status?: string;
        captured?: boolean;
        created_at?: number;
        error_description?: string | null;
      };
    };
    order?: {
      entity?: {
        id?: string;
        amount?: number;
        amount_paid?: number;
        currency?: string;
        status?: string;
      };
    };
    refund?: {
      entity?: {
        id?: string;
        payment_id?: string;
        amount?: number;
        currency?: string;
        status?: string;
        created_at?: number;
        notes?: Record<string, string>;
      };
    };
  };
}

export interface WebhookResult {
  httpStatus: number;
  outcome: string;
  deduplicated?: boolean;
}

export async function processRazorpayWebhook(params: {
  rawBody: string;
  signatureHeader: string | null;
  eventIdHeader: string | null;
  adminClient: PaymentAdminBridge;
}): Promise<WebhookResult> {
  const cfg = getRazorpayPartnerConfig();

  if (
    !verifyRazorpayWebhookSignature(
      params.rawBody,
      params.signatureHeader,
      cfg.webhookSecret,
    )
  ) {
    return { httpStatus: 401, outcome: "invalid_signature" };
  }

  const eventId = params.eventIdHeader?.trim();
  if (!eventId) {
    return { httpStatus: 400, outcome: "missing_event_id" };
  }

  let envelope: RazorpayWebhookEnvelope;
  try {
    envelope = JSON.parse(params.rawBody) as RazorpayWebhookEnvelope;
  } catch {
    return { httpStatus: 400, outcome: "invalid_json" };
  }

  const eventType = envelope.event?.trim();
  if (!eventType) {
    return { httpStatus: 400, outcome: "missing_event_type" };
  }

  const payloadSha256 = computeSha256Hex(params.rawBody);
  const { data: beginRows, error: beginErr } = await params.adminClient.rpc(
    "begin_payment_webhook_event",
    {
      p_event_id: eventId,
      p_event_type: eventType,
      p_razorpay_account_id: envelope.account_id ?? null,
      p_payload_sha256: payloadSha256,
    },
  );

  if (beginErr) {
    if (beginErr.code === "23505") {
      return { httpStatus: 409, outcome: "digest_mismatch" };
    }
    throw new Error(beginErr.message);
  }

  const claim = (
    Array.isArray(beginRows) ? beginRows[0] : beginRows
  ) as BeginWebhookEventRow | undefined;
  if (!claim) {
    throw new Error("Failed to record webhook deduplication entry.");
  }

  if (!claim.should_process) {
    if (claim.reason === "in_flight") {
      return { httpStatus: 202, outcome: "in_flight", deduplicated: true };
    }
    return { httpStatus: 200, outcome: claim.reason, deduplicated: true };
  }

  try {
    let finalStatus: "processed" | "ignored" = "processed";

    if (eventType === "payment.captured" || eventType === "order.paid") {
      const payment = envelope.payload?.payment?.entity;
      const order = envelope.payload?.order?.entity;
      const orderId = payment?.order_id ?? order?.id ?? null;
      const paymentId = payment?.id ?? null;

      if (
        !orderId ||
        !paymentId ||
        !payment?.amount ||
        !payment?.currency ||
        (eventType === "payment.captured" && payment.status !== "captured")
      ) {
        finalStatus = "ignored";
      } else {
        const capturedAt = payment.created_at
          ? new Date(payment.created_at * 1000).toISOString()
          : envelope.created_at
            ? new Date(envelope.created_at * 1000).toISOString()
            : null;

        const { data: confirmRows, error: confirmErr } =
          await params.adminClient.rpc("confirm_paid_appointment", {
            p_provider_order_id: orderId,
            p_provider_payment_id: paymentId,
            p_paid_amount_subunits: Number(payment.amount),
            p_paid_currency: String(payment.currency).toUpperCase(),
            p_verified_via: "webhook",
            p_provider_captured_at: capturedAt,
          });
        if (confirmErr) {
          throw new Error(confirmErr.message);
        }

        const confirmed = (
          Array.isArray(confirmRows) ? confirmRows[0] : confirmRows
        ) as ConfirmPaidAppointmentRow | undefined;

        const typedClient =
          params.adminClient as unknown as SupabaseClient<Database>;
        if (
          confirmed?.appointment_id &&
          confirmed?.business_id &&
          typeof params.adminClient.from("appointments")?.select === "function"
        ) {
          if (confirmed.outcome === "confirmed") {
            await enqueuePaidBookingConfirmedNotifications(
              {
                appointmentId: confirmed.appointment_id,
                businessId: confirmed.business_id,
              },
              typedClient,
            ).catch((e) =>
              console.error("[webhooks/razorpay] Booking notify error:", e),
            );
          } else if (
            confirmed.outcome === "amount_mismatch_refund_required" ||
            confirmed.outcome === "captured_after_expiry" ||
            confirmed.outcome === "captured_before_expiry_reported_late" ||
            confirmed.outcome === "capture_timing_unknown"
          ) {
            await enqueuePaymentFailureAlert(
              {
                appointmentId: confirmed.appointment_id,
                businessId: confirmed.business_id,
                idempotencyKey: `payment_failed:${confirmed.payment_order_id}`,
                reason:
                  "Your payment hold expired or the captured amount did not match. A refund has been flagged automatically.",
              },
              typedClient,
            ).catch((e) =>
              console.error("[webhooks/razorpay] Payment alert error:", e),
            );
          }
        }
      }
    } else if (eventType === "payment.failed") {
      const payment = envelope.payload?.payment?.entity;
      if (payment?.order_id) {
        const { data: orderRow } = await params.adminClient
          .from("payment_orders")
          .select("id, business_id, status")
          .eq("provider_order_id", payment.order_id)
          .maybeSingle();
        if (orderRow && orderRow.status === "created") {
          const reason =
            payment.error_description?.slice(0, 300) ?? "Payment attempt failed";
          await params.adminClient
            .from("payment_orders")
            .update({ failure_reason: reason })
            .eq("id", orderRow.id);
          await params.adminClient.from("audit_logs").insert({
            business_id: orderRow.business_id,
            action: "payment.attempt_failed",
            target_type: "payment_order",
            target_id: orderRow.id,
            metadata: {
              providerOrderId: payment.order_id,
              providerPaymentId: payment.id ?? null,
              reason,
            },
          });
        } else {
          finalStatus = "ignored";
        }
      } else {
        finalStatus = "ignored";
      }
    } else if (
      eventType === "refund.processed" ||
      eventType === "refund.failed"
    ) {
      const refund = envelope.payload?.refund?.entity;
      if (!refund?.id || !refund.payment_id || !refund.amount || !refund.currency) {
        finalStatus = "ignored";
      } else {
        const providerEventAt = refund.created_at
          ? new Date(refund.created_at * 1000).toISOString()
          : null;
        const { data: refundRows, error: refundErr } = await params.adminClient.rpc(
          "record_payment_refund_outcome",
          {
            p_payment_order_id: null,
            p_refund_attempt_id: null,
            p_provider_payment_id: refund.payment_id,
            p_provider_refund_id: refund.id,
            p_provider_status:
              eventType === "refund.processed" ? "processed" : "failed",
            p_refund_amount_subunits: Number(refund.amount),
            p_refund_currency: String(refund.currency).toUpperCase(),
            p_failure_reason:
              eventType === "refund.failed" ? "Razorpay refund failed" : null,
            p_provider_event_at: providerEventAt,
          },
        );
        if (refundErr) {
          if (refundErr.code === "P0002") {
            finalStatus = "ignored";
          } else {
            throw new Error(refundErr.message);
          }
        } else {
          const attempt = (
            Array.isArray(refundRows) ? refundRows[0] : refundRows
          ) as { business_id?: string; appointment_id?: string } | undefined;
          const typedClient =
            params.adminClient as unknown as SupabaseClient<Database>;
          if (
            attempt?.business_id &&
            attempt?.appointment_id &&
            typeof params.adminClient.from("appointments")?.select === "function"
          ) {
            await enqueueRefundNotification(
              {
                businessId: attempt.business_id,
                appointmentId: attempt.appointment_id,
                providerRefundId: refund.id,
                status:
                  eventType === "refund.processed" ? "processed" : "failed",
                amountSubunits: Number(refund.amount),
                currency: String(refund.currency).toUpperCase(),
              },
              typedClient,
            ).catch((e) =>
              console.error("[webhooks/razorpay] Refund notify error:", e),
            );
          }
        }
      }
    } else if (eventType === "account.app.authorization_revoked") {
      if (envelope.account_id) {
        const { data: revokedRows } = await params.adminClient
          .from("business_payment_accounts")
          .update({
            connection_status: "revoked",
            public_token: null,
            access_token_encrypted: null,
            refresh_token_encrypted: null,
            token_expires_at: null,
            revoked_at: new Date().toISOString(),
            last_error: "Merchant revoked Razorpay Partner authorization.",
          })
          .eq("razorpay_account_id", envelope.account_id)
          .select("id, business_id");

        for (const r of (revokedRows ?? []) as Array<{ id: string; business_id: string }>) {
          await params.adminClient.from("audit_logs").insert({
            business_id: r.business_id,
            action: "payment.merchant_authorization_revoked",
            target_type: "business_payment_account",
            target_id: r.id,
            metadata: { razorpayAccountId: envelope.account_id },
          });
        }
      } else {
        finalStatus = "ignored";
      }
    } else {
      finalStatus = "ignored";
    }

    await params.adminClient.rpc("complete_payment_webhook_event", {
      p_webhook_event_id: claim.webhook_event_id,
      p_status: finalStatus,
      p_error_message: null,
    });

    return { httpStatus: 200, outcome: finalStatus };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Webhook processing error";
    await params.adminClient.rpc("complete_payment_webhook_event", {
      p_webhook_event_id: claim.webhook_event_id,
      p_status: "failed",
      p_error_message: msg,
    });
    throw err;
  }
}
