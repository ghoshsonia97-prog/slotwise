import { verifyRazorpayCheckoutSignature } from "@/lib/payments/crypto";
import { getValidMerchantCredentials } from "@/lib/payments/oauth-service";
import {
  createMerchantOrder,
  fetchMerchantOrder,
  fetchMerchantPayment,
} from "@/lib/payments/razorpay-partner";
import {
  isPaymentSchemaMissingError,
  type ConfirmPaidAppointmentRow,
  type PaymentAdminBridge,
  type PaymentOrderRow,
  type ReservePaymentHoldRow,
} from "@/lib/payments/types";
import {
  getRazorpayHoldMinutes,
  getRazorpayPartnerConfig,
} from "@/schemas/server-env";
import type {
  PaymentCancelInput,
  PaymentCheckoutInput,
  PaymentVerifyInput,
} from "@/schemas/payment";

export interface CheckoutSessionResult {
  outcome: "checkout_ready" | "already_paid";
  appointmentId: string;
  paymentOrderId: string;
  bookingCode: string;
  providerOrderId: string | null;
  publicToken: string | null;
  expectedAmountSubunits: number;
  currency: string;
  paymentExpiresAt: string | null;
}

export async function createOrResumePaymentCheckout(
  input: PaymentCheckoutInput,
  params: {
    customerId: string | null;
    adminClient: PaymentAdminBridge;
    fetchImpl?: typeof fetch;
  },
): Promise<CheckoutSessionResult> {
  getRazorpayPartnerConfig();
  const holdMinutes = getRazorpayHoldMinutes();

  const { data: rpcRows, error: rpcErr } = await params.adminClient.rpc(
    "reserve_appointment_for_payment",
    {
      p_business_id: input.businessId,
      p_service_id: input.serviceId,
      p_staff_id: input.staffId,
      p_customer_id: params.customerId,
      p_customer_name: input.customerName,
      p_customer_email: input.customerEmail,
      p_customer_phone: input.customerPhone,
      p_start_at: input.startAt,
      p_notes: input.notes,
      p_hold_minutes: holdMinutes,
      p_idempotency_key: input.idempotencyKey,
    },
  );

  if (rpcErr) {
    throw new Error(rpcErr.message);
  }

  const hold = (Array.isArray(rpcRows) ? rpcRows[0] : rpcRows) as
    | ReservePaymentHoldRow
    | undefined;
  if (!hold) {
    throw new Error("Unable to reserve appointment for payment.");
  }

  if (hold.reservation_outcome === "already_paid") {
    return {
      outcome: "already_paid",
      appointmentId: hold.appointment_id,
      paymentOrderId: hold.payment_order_id,
      bookingCode: hold.booking_code,
      providerOrderId: hold.provider_order_id,
      publicToken: null,
      expectedAmountSubunits: Number(hold.expected_amount_subunits),
      currency: hold.currency,
      paymentExpiresAt: hold.payment_expires_at,
    };
  }

  const { accessToken, publicToken } = await getValidMerchantCredentials(
    {
      businessId: input.businessId,
      paymentAccountId: hold.payment_account_id,
    },
    params.adminClient,
    params.fetchImpl,
  );

  if (
    hold.reservation_outcome === "reused_order" &&
    hold.provider_order_id
  ) {
    return {
      outcome: "checkout_ready",
      appointmentId: hold.appointment_id,
      paymentOrderId: hold.payment_order_id,
      bookingCode: hold.booking_code,
      providerOrderId: hold.provider_order_id,
      publicToken,
      expectedAmountSubunits: Number(hold.expected_amount_subunits),
      currency: hold.currency,
      paymentExpiresAt: hold.payment_expires_at,
    };
  }

  const rzpOrder = await createMerchantOrder(
    {
      accessToken,
      amountSubunits: Number(hold.expected_amount_subunits),
      currency: hold.currency,
      receipt: hold.booking_code,
      notes: {
        appointmentId: hold.appointment_id,
        businessId: input.businessId,
        paymentOrderId: hold.payment_order_id,
      },
    },
    params.fetchImpl,
  );

  const { error: attachErr } = await params.adminClient.rpc(
    "attach_provider_order",
    {
      p_payment_order_id: hold.payment_order_id,
      p_business_id: input.businessId,
      p_provider_order_id: rzpOrder.id,
    },
  );

  if (attachErr) {
    throw new Error(attachErr.message);
  }

  return {
    outcome: "checkout_ready",
    appointmentId: hold.appointment_id,
    paymentOrderId: hold.payment_order_id,
    bookingCode: hold.booking_code,
    providerOrderId: rzpOrder.id,
    publicToken,
    expectedAmountSubunits: Number(hold.expected_amount_subunits),
    currency: hold.currency,
    paymentExpiresAt: hold.payment_expires_at,
  };
}

export async function verifyAndConfirmCheckoutPayment(
  input: PaymentVerifyInput,
  params: {
    adminClient: PaymentAdminBridge;
    fetchImpl?: typeof fetch;
  },
): Promise<ConfirmPaidAppointmentRow> {
  const cfg = getRazorpayPartnerConfig();

  const { data: orderData, error: orderErr } = await params.adminClient
    .from("payment_orders")
    .select("*")
    .eq("appointment_id", input.appointmentId)
    .eq("provider_order_id", input.razorpayOrderId)
    .maybeSingle();

  const order = orderData as PaymentOrderRow | null;
  if (orderErr || !order) {
    throw new Error("PAYMENT_ORDER_NOT_FOUND: Matching payment order not found.");
  }

  if (!order.provider_order_id) {
    throw new Error("PAYMENT_ORDER_NOT_FOUND: Matching provider order missing.");
  }

  const signatureValid = verifyRazorpayCheckoutSignature(
    order.provider_order_id,
    input.razorpayPaymentId,
    input.razorpaySignature,
    cfg.clientSecret,
  );
  if (!signatureValid) {
    throw new Error(
      "INVALID_PAYMENT_SIGNATURE: Razorpay checkout signature verification failed.",
    );
  }

  const { accessToken } = await getValidMerchantCredentials(
    {
      businessId: order.business_id,
      paymentAccountId: order.payment_account_id,
    },
    params.adminClient,
    params.fetchImpl,
  );

  const [rzpPayment, rzpOrder] = await Promise.all([
    fetchMerchantPayment(
      { accessToken, paymentId: input.razorpayPaymentId },
      params.fetchImpl,
    ),
    fetchMerchantOrder(
      { accessToken, orderId: input.razorpayOrderId },
      params.fetchImpl,
    ),
  ]);

  if (rzpPayment.order_id !== order.provider_order_id || rzpOrder.id !== order.provider_order_id) {
    throw new Error(
      "PAYMENT_ORDER_MISMATCH: Provider payment does not belong to this appointment order.",
    );
  }

  if (rzpPayment.status !== "captured" || !rzpPayment.captured) {
    throw new Error(
      `PAYMENT_NOT_CAPTURED: Payment is in status ${rzpPayment.status}.`,
    );
  }

  const capturedAt = rzpPayment.created_at
    ? new Date(rzpPayment.created_at * 1000).toISOString()
    : null;

  const { data: confirmRows, error: confirmErr } = await params.adminClient.rpc(
    "confirm_paid_appointment",
    {
      p_provider_order_id: input.razorpayOrderId,
      p_provider_payment_id: rzpPayment.id,
      p_paid_amount_subunits: Number(rzpPayment.amount),
      p_paid_currency: String(rzpPayment.currency).toUpperCase(),
      p_verified_via: "checkout_verify",
      p_provider_captured_at: capturedAt,
    },
  );

  if (confirmErr) {
    throw new Error(confirmErr.message);
  }

  const confirmed = (
    Array.isArray(confirmRows) ? confirmRows[0] : confirmRows
  ) as ConfirmPaidAppointmentRow | undefined;
  if (!confirmed) {
    throw new Error("Unable to confirm payment state.");
  }

  return confirmed;
}

export async function cancelPendingPaymentHold(
  input: PaymentCancelInput,
  adminClient: PaymentAdminBridge,
): Promise<{ released: boolean }> {
  getRazorpayPartnerConfig();
  const { data, error } = await adminClient.rpc("release_unpaid_appointment", {
    p_appointment_id: input.appointmentId,
    p_reason: input.reason ?? "Payment checkout cancelled",
  });
  if (error) {
    throw new Error(error.message);
  }
  return { released: Boolean(data) };
}

export async function expireUnpaidAppointmentsSafely(
  adminClient: PaymentAdminBridge,
  limit = 200,
): Promise<number> {
  const { data, error } = await adminClient.rpc("expire_unpaid_appointments", {
    p_limit: limit,
  });
  if (error) {
    if (isPaymentSchemaMissingError(error)) {
      return 0;
    }
    console.error("[payments/cron] expire_unpaid_appointments failed:", error.message);
    return 0;
  }
  return typeof data === "number" ? data : 0;
}
