import {
  computeSha256Hex,
  createSignedGuestCancelCapability,
  timingSafeTextEqual,
  verifyRazorpayCheckoutSignature,
  type GuestCancelCapabilityResult,
} from "@/lib/payments/crypto";
import {
  findMatchingGuestCancelTokens,
  parseGuestCancelCookieTokens,
} from "@/lib/payments/guest-cancel";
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
    onGuestCancelCapability?: (cap: GuestCancelCapabilityResult) => void;
  },
): Promise<CheckoutSessionResult> {
  const cfg = getRazorpayPartnerConfig();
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
    if (!params.customerId) {
      await issueGuestCancelCapability({
        businessId: input.businessId,
        appointmentId: hold.appointment_id,
        paymentOrderId: hold.payment_order_id,
        providerOrderId: hold.provider_order_id,
        expiresAtIso: hold.payment_expires_at,
        oauthStateSecret: cfg.oauthStateSecret,
        adminClient: params.adminClient,
        onGuestCancelCapability: params.onGuestCancelCapability,
      });
    }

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

  if (!params.customerId) {
    await issueGuestCancelCapability({
      businessId: input.businessId,
      appointmentId: hold.appointment_id,
      paymentOrderId: hold.payment_order_id,
      providerOrderId: rzpOrder.id,
      expiresAtIso: hold.payment_expires_at,
      oauthStateSecret: cfg.oauthStateSecret,
      adminClient: params.adminClient,
      onGuestCancelCapability: params.onGuestCancelCapability,
    });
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

async function issueGuestCancelCapability(params: {
  businessId: string;
  appointmentId: string;
  paymentOrderId: string;
  providerOrderId: string;
  expiresAtIso: string | null;
  oauthStateSecret: string;
  adminClient: PaymentAdminBridge;
  onGuestCancelCapability?: (cap: GuestCancelCapabilityResult) => void;
}): Promise<void> {
  const cap = createSignedGuestCancelCapability(
    {
      businessId: params.businessId,
      appointmentId: params.appointmentId,
      paymentOrderId: params.paymentOrderId,
      providerOrderId: params.providerOrderId,
      expiresAtIso: params.expiresAtIso,
    },
    params.oauthStateSecret,
  );

  // Fail closed unless the guest cancellation capability hash migration is applied
  // and the payment_orders row accepts the SHA-256 hash binding.
  const { data: persisted, error: persistErr } = await params.adminClient.rpc(
    "set_payment_order_cancel_token_hash",
    {
      p_payment_order_id: params.paymentOrderId,
      p_business_id: params.businessId,
      p_token_hash: cap.tokenHash,
      p_expires_at: cap.expiresAt,
    },
  );

  if (persistErr || persisted !== true) {
    throw new Error(
      "GUEST_CANCEL_CAPABILITY_UNAVAILABLE: Unable to bind guest cancellation capability.",
    );
  }

  params.onGuestCancelCapability?.(cap);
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

export async function authorizeAndCancelPaymentHold(params: {
  input: PaymentCancelInput;
  authenticatedUserId: string | null;
  cookieValue: string | undefined | null;
  adminClient: PaymentAdminBridge;
  nowMs?: number;
}): Promise<{
  authorized: boolean;
  released: boolean;
  shouldPruneCookie: boolean;
}> {
  const cfg = getRazorpayPartnerConfig();
  const nowMs = params.nowMs ?? Date.now();
  const { input, authenticatedUserId, cookieValue, adminClient } = params;
  const cookieTokens = parseGuestCancelCookieTokens(cookieValue);

  // Fail closed before querying DB for unauthenticated callers lacking a
  // cryptographically valid capability bound to (appointmentId, providerOrderId).
  if (!authenticatedUserId) {
    const preMatches = findMatchingGuestCancelTokens(
      cookieTokens,
      cfg.oauthStateSecret,
      {
        appointmentId: input.appointmentId,
        providerOrderId: input.providerOrderId,
        nowMs,
      },
    );
    if (preMatches.length === 0) {
      return {
        authorized: false,
        released: false,
        shouldPruneCookie: cookieTokens.length > 0,
      };
    }
  }

  const orderRes = await adminClient
    .from("payment_orders")
    .select("id, business_id, appointment_id, provider_order_id, status")
    .eq("appointment_id", input.appointmentId)
    .eq("provider_order_id", input.providerOrderId)
    .maybeSingle();

  const orderRow = orderRes.data as {
    id: string;
    business_id: string;
    appointment_id: string;
    provider_order_id: string | null;
    status: string;
  } | null;

  if (orderRes.error || !orderRow || !orderRow.provider_order_id) {
    return {
      authorized: false,
      released: false,
      shouldPruneCookie: cookieTokens.length > 0,
    };
  }

  const { data: aptData, error: aptErr } = await adminClient
    .from("appointments")
    .select("id, business_id, customer_id, status")
    .eq("id", input.appointmentId)
    .maybeSingle();

  const aptRow = aptData as {
    id: string;
    business_id: string;
    customer_id: string | null;
    status: string;
  } | null;

  if (aptErr || !aptRow || aptRow.business_id !== orderRow.business_id) {
    return {
      authorized: false,
      released: false,
      shouldPruneCookie: cookieTokens.length > 0,
    };
  }

  // Authenticated customer appointment: preserve strict owner-customer check.
  if (aptRow.customer_id) {
    if (!authenticatedUserId || authenticatedUserId !== aptRow.customer_id) {
      return {
        authorized: false,
        released: false,
        shouldPruneCookie: cookieTokens.length > 0,
      };
    }
    const res = await cancelPendingPaymentHold(input, adminClient);
    return {
      authorized: true,
      released: res.released,
      shouldPruneCookie: cookieTokens.length > 0,
    };
  }

  // Guest appointment (customer_id IS NULL): prevent authenticated users from
  // exercising a guest capability and require valid cryptographic binding.
  if (authenticatedUserId !== null) {
    return {
      authorized: false,
      released: false,
      shouldPruneCookie: false,
    };
  }

  const matchedCandidates = findMatchingGuestCancelTokens(
    cookieTokens,
    cfg.oauthStateSecret,
    {
      businessId: aptRow.business_id,
      appointmentId: aptRow.id,
      paymentOrderId: orderRow.id,
      providerOrderId: orderRow.provider_order_id,
      nowMs,
    },
  );
  const candidate = matchedCandidates[0];
  if (!candidate) {
    return {
      authorized: false,
      released: false,
      shouldPruneCookie: cookieTokens.length > 0,
    };
  }

  const { data: hashRowData, error: hashErr } = await adminClient
    .from("payment_orders")
    .select(
      "guest_cancel_token_hash, guest_cancel_token_expires_at, guest_cancel_token_used_at",
    )
    .eq("id", orderRow.id)
    .maybeSingle();

  if (hashErr) {
    throw new Error("GUEST_CANCEL_CAPABILITY_UNAVAILABLE");
  }

  const hashRow = hashRowData as {
    guest_cancel_token_hash: string | null;
    guest_cancel_token_expires_at: string | null;
    guest_cancel_token_used_at: string | null;
  } | null;

  const tokenHash = computeSha256Hex(candidate.token);
  const storedExpiresMs = hashRow?.guest_cancel_token_expires_at
    ? new Date(hashRow.guest_cancel_token_expires_at).getTime()
    : Number.NaN;
  if (
    !hashRow?.guest_cancel_token_hash ||
    hashRow.guest_cancel_token_used_at ||
    !Number.isFinite(storedExpiresMs) ||
    storedExpiresMs <= nowMs ||
    !timingSafeTextEqual(hashRow.guest_cancel_token_hash, tokenHash)
  ) {
    return {
      authorized: false,
      released: false,
      shouldPruneCookie: true,
    };
  }

  // Fail closed without fallback: guest cancellation requires the atomic
  // consume_guest_cancel_and_release RPC (migration 20261228000001).
  const { data: rpcRows, error: rpcErr } = await adminClient.rpc(
    "consume_guest_cancel_and_release",
    {
      p_appointment_id: aptRow.id,
      p_provider_order_id: input.providerOrderId,
      p_token_hash: tokenHash,
      p_reason: input.reason ?? "Payment checkout cancelled",
    },
  );

  if (rpcErr) {
    throw new Error("GUEST_CANCEL_CAPABILITY_UNAVAILABLE");
  }

  const rpcResult = (Array.isArray(rpcRows) ? rpcRows[0] : rpcRows) as
    | { authorized?: boolean; released?: boolean }
    | null
    | undefined;
  if (!rpcResult || rpcResult.authorized !== true) {
    return {
      authorized: false,
      released: false,
      shouldPruneCookie: true,
    };
  }

  return {
    authorized: true,
    released: Boolean(rpcResult.released),
    shouldPruneCookie: true,
  };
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
