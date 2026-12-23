import type { SupabaseClient } from "@supabase/supabase-js";
import { isPendingPaymentStatus } from "@/lib/constants/business";
import { isValidEmailAddress } from "@/lib/email/resend";
import {
  enqueueNotificationEvent,
  processNotificationOutbox,
  type SendEmailFn,
} from "@/lib/notifications/outbox";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { AppointmentStatus, Database } from "@/types/database";

async function resolveOwnerRecipientEmail(
  admin: SupabaseClient<Database>,
  businessId: string,
): Promise<{
  recipientEmail: string | null;
  notifyNewBooking: boolean;
  notifyPendingRequest: boolean;
  notifyCancellation: boolean;
  businessName: string;
  businessSlug: string;
  timezone: string;
  ownerId: string;
} | null> {
  const { data: business } = await admin
    .from("businesses")
    .select(
      "id, owner_id, name, slug, email, timezone, notify_owner_new_booking, notify_owner_pending_request, notify_owner_cancellation",
    )
    .eq("id", businessId)
    .maybeSingle();

  if (!business) return null;

  let recipientEmail = isValidEmailAddress(business.email)
    ? business.email
    : null;

  if (!recipientEmail) {
    const { data: ownerProfile } = await admin
      .from("profiles")
      .select("email")
      .eq("id", business.owner_id)
      .maybeSingle();
    if (isValidEmailAddress(ownerProfile?.email)) {
      recipientEmail = ownerProfile?.email ?? null;
    }
  }

  return {
    recipientEmail,
    notifyNewBooking: business.notify_owner_new_booking,
    notifyPendingRequest: business.notify_owner_pending_request,
    notifyCancellation: business.notify_owner_cancellation,
    businessName: business.name,
    businessSlug: business.slug,
    timezone: business.timezone,
    ownerId: business.owner_id,
  };
}

/**
 * Enqueues business-owner email and in-app alerts after a booking is committed.
 * The customer email ('booking_created:<id>') is already inserted inside the
 * book_appointment SQL transaction.
 */
export async function enqueueBookingCreatedNotifications(
  params: {
    appointmentId: string;
    businessId: string;
    bookingCode: string;
    serviceName: string;
    startAt: string;
    status: AppointmentStatus;
    customerName: string;
  },
  adminClient?: SupabaseClient<Database>,
): Promise<void> {
  const admin = adminClient ?? createSupabaseAdminClient();
  const ownerCtx = await resolveOwnerRecipientEmail(admin, params.businessId);
  if (!ownerCtx) return;

  const isPending = params.status === "pending";
  const shouldEmailOwner = isPending
    ? ownerCtx.notifyPendingRequest
    : ownerCtx.notifyNewBooking;

  let duplicateOutbox = false;
  if (ownerCtx.recipientEmail && shouldEmailOwner) {
    const enqueueRes = await enqueueNotificationEvent(
      {
        idempotencyKey: `owner_booking_created:${params.appointmentId}`,
        recipientEmail: ownerCtx.recipientEmail,
        templateName: isPending ? "owner_pending_request" : "owner_new_booking",
        payload: {
          appointmentId: params.appointmentId,
          businessId: params.businessId,
          bookingCode: params.bookingCode,
          businessName: ownerCtx.businessName,
          businessSlug: ownerCtx.businessSlug,
          serviceName: params.serviceName,
          startAt: params.startAt,
          timezone: ownerCtx.timezone,
          status: params.status,
          customerName: params.customerName,
        },
      },
      admin,
    );
    duplicateOutbox = Boolean(enqueueRes.duplicate);
  }

  if (!duplicateOutbox) {
    await admin.from("notifications").insert({
      user_id: ownerCtx.ownerId,
      business_id: params.businessId,
      type: isPending ? "owner_pending_request" : "owner_new_booking",
      title: isPending
        ? "Booking request awaiting approval"
        : "New booking confirmed",
      body: `${params.customerName} booked ${params.serviceName} (${params.bookingCode}).`,
      action_url: `/dashboard/${params.businessId}/appointments`,
    });
  }
}

/**
 * Enqueues customer and owner emails for booking status transitions
 * (pending -> confirmed = accepted, pending -> cancelled = rejected,
 * confirmed/checked_in/in_progress -> cancelled = cancelled).
 */
export async function enqueueAppointmentStatusNotifications(
  params: {
    appointmentId: string;
    businessId: string;
    previousStatus: AppointmentStatus;
    nextStatus: AppointmentStatus;
    cancellationReason?: string | null;
  },
  adminClient?: SupabaseClient<Database>,
): Promise<void> {
  if (
    params.previousStatus === params.nextStatus ||
    isPendingPaymentStatus(params.previousStatus) ||
    isPendingPaymentStatus(params.nextStatus)
  ) {
    return;
  }

  const admin = adminClient ?? createSupabaseAdminClient();
  const [{ data: apt }, ownerCtx] = await Promise.all([
    admin
      .from("appointments")
      .select(
        "id, customer_id, customer_name, customer_email, service_name_snapshot, booking_code, checkin_token, start_at, end_at, status, cancellation_reason",
      )
      .eq("id", params.appointmentId)
      .eq("business_id", params.businessId)
      .maybeSingle(),
    resolveOwnerRecipientEmail(admin, params.businessId),
  ]);

  if (!apt || !ownerCtx) return;

  const checkinToken: string | null =
    (apt.checkin_token as string | null) ?? null;
  const passActionUrl = checkinToken
    ? `/bookings/${checkinToken}`
    : "/account";

  const basePayload = {
    appointmentId: apt.id,
    businessId: params.businessId,
    bookingCode: apt.booking_code,
    checkinToken,
    businessName: ownerCtx.businessName,
    businessSlug: ownerCtx.businessSlug,
    serviceName: apt.service_name_snapshot,
    startAt: apt.start_at,
    endAt: apt.end_at,
    timezone: ownerCtx.timezone,
    status: apt.status,
    customerName: apt.customer_name,
    cancellationReason: params.cancellationReason ?? apt.cancellation_reason,
  };

  if (params.previousStatus === "pending" && params.nextStatus === "confirmed") {
    if (isValidEmailAddress(apt.customer_email)) {
      await enqueueNotificationEvent(
        {
          idempotencyKey: `booking_accepted:${apt.id}`,
          recipientEmail: apt.customer_email,
          templateName: "booking_accepted",
          payload: basePayload,
        },
        admin,
      );
    }

    if (apt.customer_id) {
      await admin.from("notifications").insert({
        user_id: apt.customer_id,
        business_id: params.businessId,
        type: "booking_accepted",
        title: "Booking request accepted",
        body: `${apt.service_name_snapshot} at ${ownerCtx.businessName} (${apt.booking_code}) is confirmed.`,
        action_url: passActionUrl,
      });
    }
    return;
  }

  if (params.nextStatus === "cancelled") {
    const isRejected = params.previousStatus === "pending";
    const customerTemplate = isRejected ? "booking_rejected" : "booking_cancelled";

    if (isValidEmailAddress(apt.customer_email)) {
      await enqueueNotificationEvent(
        {
          idempotencyKey: `${customerTemplate}:${apt.id}`,
          recipientEmail: apt.customer_email,
          templateName: customerTemplate,
          payload: basePayload,
        },
        admin,
      );
    }

    if (apt.customer_id) {
      await admin.from("notifications").insert({
        user_id: apt.customer_id,
        business_id: params.businessId,
        type: customerTemplate,
        title: isRejected ? "Booking request declined" : "Appointment cancelled",
        body: `${apt.service_name_snapshot} at ${ownerCtx.businessName} (${apt.booking_code}) was ${isRejected ? "declined" : "cancelled"}.`,
        action_url: passActionUrl,
      });
    }

    if (ownerCtx.notifyCancellation && ownerCtx.recipientEmail) {
      await enqueueNotificationEvent(
        {
          idempotencyKey: `owner_booking_cancelled:${apt.id}`,
          recipientEmail: ownerCtx.recipientEmail,
          templateName: "owner_booking_cancelled",
          payload: basePayload,
        },
        admin,
      );
    }
  }
}

export async function enqueuePaidBookingConfirmedNotifications(
  params: {
    appointmentId: string;
    businessId: string;
  },
  adminClient?: SupabaseClient<Database>,
): Promise<void> {
  const admin = adminClient ?? createSupabaseAdminClient();
  const { data: apt } = await admin
    .from("appointments")
    .select(
      "id, business_id, booking_code, service_name_snapshot, start_at, status, customer_name",
    )
    .eq("id", params.appointmentId)
    .eq("business_id", params.businessId)
    .maybeSingle();

  if (!apt || isPendingPaymentStatus(apt.status)) {
    return;
  }

  await enqueueBookingCreatedNotifications(
    {
      appointmentId: apt.id,
      businessId: apt.business_id,
      bookingCode: apt.booking_code,
      serviceName: apt.service_name_snapshot,
      startAt: apt.start_at,
      status: apt.status,
      customerName: apt.customer_name,
    },
    admin,
  );
}

export async function enqueuePaymentFailureAlert(
  params: {
    appointmentId: string;
    businessId: string;
    idempotencyKey: string;
    reason: string;
  },
  adminClient?: SupabaseClient<Database>,
): Promise<void> {
  const admin = adminClient ?? createSupabaseAdminClient();
  const [{ data: apt }, ownerCtx] = await Promise.all([
    admin
      .from("appointments")
      .select(
        "id, business_id, customer_id, customer_name, customer_email, service_name_snapshot, booking_code, start_at, end_at, status",
      )
      .eq("id", params.appointmentId)
      .eq("business_id", params.businessId)
      .maybeSingle(),
    resolveOwnerRecipientEmail(admin, params.businessId),
  ]);

  if (!apt || !ownerCtx || !isValidEmailAddress(apt.customer_email)) {
    return;
  }

  await enqueueNotificationEvent(
    {
      idempotencyKey: params.idempotencyKey,
      recipientEmail: apt.customer_email,
      templateName: "payment_failed",
      payload: {
        appointmentId: apt.id,
        businessId: params.businessId,
        bookingCode: apt.booking_code,
        businessName: ownerCtx.businessName,
        businessSlug: ownerCtx.businessSlug,
        serviceName: apt.service_name_snapshot,
        startAt: apt.start_at,
        endAt: apt.end_at,
        timezone: ownerCtx.timezone,
        status: apt.status,
        customerName: apt.customer_name,
        paymentFailureReason: params.reason,
      },
    },
    admin,
  );
}

export async function enqueueRefundNotification(
  params: {
    businessId: string;
    appointmentId: string;
    providerRefundId: string;
    status: "processed" | "failed";
    amountSubunits: number;
    currency: string;
    reason?: string | null;
  },
  adminClient?: SupabaseClient<Database>,
): Promise<void> {
  const admin = adminClient ?? createSupabaseAdminClient();
  const [{ data: apt }, ownerCtx] = await Promise.all([
    admin
      .from("appointments")
      .select(
        "id, customer_id, customer_name, customer_email, service_name_snapshot, booking_code, start_at, end_at, status",
      )
      .eq("id", params.appointmentId)
      .eq("business_id", params.businessId)
      .maybeSingle(),
    resolveOwnerRecipientEmail(admin, params.businessId),
  ]);

  if (!apt || !ownerCtx) return;

  const amountDisplay = `${(params.amountSubunits / 100).toFixed(2)} ${params.currency.toUpperCase()}`;

  if (params.status === "processed" && isValidEmailAddress(apt.customer_email)) {
    await enqueueNotificationEvent(
      {
        idempotencyKey: `refund_processed:${params.providerRefundId}`,
        recipientEmail: apt.customer_email,
        templateName: "payment_refund_processed",
        payload: {
          appointmentId: apt.id,
          businessId: params.businessId,
          bookingCode: apt.booking_code,
          businessName: ownerCtx.businessName,
          businessSlug: ownerCtx.businessSlug,
          serviceName: apt.service_name_snapshot,
          startAt: apt.start_at,
          endAt: apt.end_at,
          timezone: ownerCtx.timezone,
          status: apt.status,
          customerName: apt.customer_name,
          paymentAmountDisplay: amountDisplay,
        },
      },
      admin,
    );
  } else if (params.status === "failed" && ownerCtx.recipientEmail) {
    await enqueueNotificationEvent(
      {
        idempotencyKey: `refund_failed:${params.providerRefundId}`,
        recipientEmail: ownerCtx.recipientEmail,
        templateName: "payment_refund_failed",
        payload: {
          appointmentId: apt.id,
          businessId: params.businessId,
          bookingCode: apt.booking_code,
          businessName: ownerCtx.businessName,
          businessSlug: ownerCtx.businessSlug,
          serviceName: apt.service_name_snapshot,
          startAt: apt.start_at,
          endAt: apt.end_at,
          timezone: ownerCtx.timezone,
          status: apt.status,
          customerName: apt.customer_name,
          paymentAmountDisplay: amountDisplay,
          paymentFailureReason:
            params.reason ?? "Razorpay marked the refund attempt as failed.",
        },
      },
      admin,
    );
  }
}

export async function flushPendingNotificationsSafely(options?: {
  limit?: number;
  sendEmailFn?: SendEmailFn;
}): Promise<void> {
  try {
    await processNotificationOutbox({
      limit: options?.limit ?? 10,
      sendEmailFn: options?.sendEmailFn,
    });
  } catch (err) {
    console.error("[notifications] Asynchronous outbox flush failed:", err);
  }
}
