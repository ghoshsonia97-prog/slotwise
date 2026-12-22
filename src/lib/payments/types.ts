import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  PaymentOrderLifecycleStatus,
  PaymentRefundLifecycleStatus,
} from "@/lib/constants/business";

export type PaymentConnectionStatus =
  | "disconnected"
  | "connected"
  | "revoked"
  | "error";

export type WebhookProcessingStatus =
  | "received"
  | "processing"
  | "processed"
  | "ignored"
  | "failed";

export interface BusinessPaymentAccountRow {
  id: string;
  business_id: string;
  provider: "razorpay";
  connection_status: PaymentConnectionStatus;
  razorpay_account_id: string | null;
  public_token: string | null;
  access_token_encrypted: string | null;
  refresh_token_encrypted: string | null;
  token_expires_at: string | null;
  refresh_token_expires_at: string | null;
  scopes: string[];
  supported_currencies: string[];
  is_live_mode: boolean;
  connected_by: string | null;
  connected_at: string | null;
  revoked_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaymentOrderRow {
  id: string;
  business_id: string;
  appointment_id: string;
  payment_account_id: string;
  requested_staff_id: string | null;
  provider: "razorpay";
  idempotency_key: string;
  provider_order_id: string | null;
  provider_payment_id: string | null;
  expected_amount_subunits: number;
  currency: string;
  captured_amount_subunits: number | null;
  captured_currency: string | null;
  status: PaymentOrderLifecycleStatus;
  refund_status: PaymentRefundLifecycleStatus;
  refund_amount_subunits: number | null;
  provider_captured_at: string | null;
  late_capture_classification: string | null;
  verified_via: "checkout_verify" | "webhook" | null;
  failure_reason: string | null;
  metadata: Record<string, unknown>;
  verified_at: string | null;
  refunded_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaymentRefundAttemptRow {
  id: string;
  business_id: string;
  payment_order_id: string;
  appointment_id: string;
  attempt_number: number;
  idempotency_key: string;
  provider_payment_id: string;
  provider_refund_id: string | null;
  intended_amount_subunits: number;
  currency: string;
  provider_refund_amount_subunits: number | null;
  provider_status: "created" | "pending" | "processed" | "failed" | null;
  status: PaymentRefundLifecycleStatus;
  reason: string | null;
  failure_reason: string | null;
  requested_by: string | null;
  requested_at: string;
  last_provider_event_at: string | null;
  processed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReservePaymentHoldRow {
  reservation_outcome:
    | "created_hold"
    | "reused_order"
    | "resume_order_creation"
    | "already_paid";
  appointment_id: string;
  payment_order_id: string;
  payment_account_id: string;
  provider_order_id: string | null;
  order_status: PaymentOrderLifecycleStatus;
  booking_code: string;
  expected_amount_subunits: number;
  currency: string;
  payment_expires_at: string | null;
}

export interface ConfirmPaidAppointmentRow {
  outcome: string;
  appointment_id: string;
  payment_order_id: string;
  business_id: string;
  appointment_status: string;
  booking_code: string;
  checkin_token: string | null;
}

export interface BeginWebhookEventRow {
  should_process: boolean;
  webhook_event_id: string;
  current_status: WebhookProcessingStatus;
  reason: string;
}

export interface ClaimRefundRow {
  claim_outcome: string;
  claimed: boolean;
  requires_provider_reconciliation: boolean;
  refund_attempt_id: string | null;
  attempt_number: number | null;
  refund_idempotency_key: string | null;
  business_id: string;
  appointment_id: string;
  payment_account_id: string;
  provider_payment_id: string | null;
  intended_amount_subunits: number | null;
  currency: string;
  refund_status: PaymentRefundLifecycleStatus;
  provider_refund_id: string | null;
}

/**
 * Minimal structural query/RPC interface over SupabaseClient so payment services
 * compile strictly against current Migrations 01-16 generated types while remaining
 * mockable in unit tests and ready for Migrations 12A/12B once deployed.
 */
export interface UntypedSupabaseQueryResult<T = unknown> {
  data: T | null;
  error: { code?: string; message: string } | null;
}

export interface PaymentAdminBridge {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from(table: string): any;
  rpc(
    fn: string,
    args?: Record<string, unknown>,
  ): Promise<UntypedSupabaseQueryResult>;
}

export function asPaymentAdminBridge(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: SupabaseClient<any>,
): PaymentAdminBridge {
  return client as unknown as PaymentAdminBridge;
}

export function isPaymentSchemaMissingError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  return (
    error.code === "PGRST202" ||
    error.code === "PGRST205" ||
    error.code === "42883" ||
    error.code === "42P01"
  );
}
