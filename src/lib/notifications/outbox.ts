import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isValidEmailAddress,
  sendEmailWithResend,
  type ResendTransportConfig,
  type SendEmailResult,
} from "@/lib/email/resend";
import {
  renderNotificationEmail,
  type EmailRenderContext,
  type NotificationTemplateName,
} from "@/lib/email/templates";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Database, Json, Tables } from "@/types/database";

export const DEFAULT_OUTBOX_MAX_ATTEMPTS = 5;
const RETRY_DELAY_SECONDS = [60, 120, 240, 480, 960];

export type SendEmailFn = (
  input: Parameters<typeof sendEmailWithResend>[0],
  config?: ResendTransportConfig,
) => Promise<SendEmailResult>;

export interface EnqueueNotificationInput {
  idempotencyKey: string;
  recipientEmail: string;
  templateName: NotificationTemplateName;
  payload: Record<string, unknown>;
  scheduledFor?: string;
}

export interface OutboxProcessSummary {
  claimed: number;
  sent: number;
  failed: number;
  skipped: number;
  suppressed: number;
  blocked: number;
  results: Array<{
    outboxId: number;
    idempotencyKey: string;
    templateName: string;
    status: "sent" | "failed";
    attempts: number;
    retryScheduled: boolean;
    suppressed?: boolean;
    blockedByIsolation?: boolean;
    redirectedTo?: string | null;
    messageId?: string | null;
    error?: string | null;
  }>;
}

const SUPPORTED_TEMPLATES = new Set<NotificationTemplateName>([
  "booking_confirmed",
  "booking_requested",
  "booking_accepted",
  "booking_rejected",
  "booking_cancelled",
  "booking_rescheduled",
  "appointment_reminder",
  "owner_new_booking",
  "owner_pending_request",
  "owner_booking_cancelled",
  "owner_upcoming_reminder",
  "payment_failed",
  "payment_refund_processed",
  "payment_refund_failed",
  "staff_invite",
]);

const NON_APPOINTMENT_TEMPLATES = new Set<NotificationTemplateName>([
  "payment_failed",
  "payment_refund_processed",
  "payment_refund_failed",
  "staff_invite",
]);

function asRecord(value: Json): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

export function computeNextRetryIso(
  attempts: number,
  maxAttempts: number,
  now = new Date(),
): string | null {
  if (attempts >= maxAttempts) {
    return null;
  }
  const idx = Math.min(Math.max(attempts - 1, 0), RETRY_DELAY_SECONDS.length - 1);
  const delayMs = RETRY_DELAY_SECONDS[idx] * 1000;
  return new Date(now.getTime() + delayMs).toISOString();
}

export function getAppBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(
    /\/+$/,
    "",
  );
}

export async function enqueueNotificationEvent(
  input: EnqueueNotificationInput,
  adminClient?: SupabaseClient<Database>,
): Promise<{ enqueued: boolean; duplicate?: boolean }> {
  const email = input.recipientEmail.trim();
  if (!email) {
    return { enqueued: false };
  }

  const admin = adminClient ?? createSupabaseAdminClient();
  const { data, error } = await admin
    .from("notification_outbox")
    .upsert(
      {
        idempotency_key: input.idempotencyKey,
        recipient_email: email,
        template_name: input.templateName,
        payload: input.payload as Json,
        scheduled_for: input.scheduledFor ?? new Date().toISOString(),
      },
      {
        onConflict: "idempotency_key",
        ignoreDuplicates: true,
      },
    )
    .select("id");

  if (error) {
    throw error;
  }

  return {
    enqueued: true,
    duplicate: !data || data.length === 0,
  };
}

async function resolveContextForOutboxRow(
  row: Tables<"notification_outbox">,
  admin: SupabaseClient<Database>,
  appUrl: string,
): Promise<{
  context: EmailRenderContext | null;
  skipReason?: string;
}> {
  const payload = asRecord(row.payload);
  const appointmentId = asString(payload.appointmentId);

  let appointment: Tables<"appointments"> | null = null;
  let business: Pick<
    Tables<"businesses">,
    | "id"
    | "name"
    | "slug"
    | "logo_url"
    | "email"
    | "phone"
    | "address_line1"
    | "city"
    | "state"
    | "postal_code"
    | "country"
    | "timezone"
  > | null = null;

  if (appointmentId) {
    const { data: aptData } = await admin
      .from("appointments")
      .select("*")
      .eq("id", appointmentId)
      .maybeSingle();
    appointment = aptData;

    if (appointment) {
      const { data: bizData } = await admin
        .from("businesses")
        .select(
          "id, name, slug, logo_url, email, phone, address_line1, city, state, postal_code, country, timezone",
        )
        .eq("id", appointment.business_id)
        .maybeSingle();
      business = bizData;

      // Guard scheduled reminders against cancelled / completed appointments or user opt-out
      if (
        row.template_name === "appointment_reminder" ||
        row.template_name === "owner_upcoming_reminder"
      ) {
        if (appointment.status !== "confirmed") {
          return {
            context: null,
            skipReason: `Skipped reminder because appointment status is ${appointment.status}.`,
          };
        }
        if (
          row.template_name === "appointment_reminder" &&
          appointment.customer_id
        ) {
          const { data: profile } = await admin
            .from("profiles")
            .select("email_reminders_enabled")
            .eq("id", appointment.customer_id)
            .maybeSingle();
          if (profile && profile.email_reminders_enabled === false) {
            return {
              context: null,
              skipReason: "Skipped reminder because customer disabled email reminders.",
            };
          }
        }
      }
    }
  } else {
    const businessId = asString(payload.businessId);
    if (businessId) {
      const { data: bizData } = await admin
        .from("businesses")
        .select(
          "id, name, slug, logo_url, email, phone, address_line1, city, state, postal_code, country, timezone",
        )
        .eq("id", businessId)
        .maybeSingle();
      business = bizData;
    }
  }

  const businessAddress = business
    ? [
        business.address_line1,
        business.city,
        business.state,
        business.postal_code,
        business.country,
      ]
        .filter(Boolean)
        .join(", ") || null
    : asString(payload.businessAddress);

  const priceSnapshot = appointment?.price_snapshot ?? payload.price;
  const currencySnapshot =
    appointment?.currency_snapshot ?? asString(payload.currency) ?? "INR";
  const priceDisplay =
    typeof priceSnapshot === "number"
      ? priceSnapshot > 0
        ? `${priceSnapshot.toFixed(2)} ${currencySnapshot}`
        : "Free"
      : asString(payload.priceDisplay);

  const businessName =
    business?.name ?? asString(payload.businessName) ?? "Slotwise Business";
  const bookingCode =
    appointment?.booking_code ?? asString(payload.bookingCode) ?? "—";
  const serviceName =
    appointment?.service_name_snapshot ??
    asString(payload.serviceName) ??
    "Appointment";
  const startAt =
    appointment?.start_at ??
    asString(payload.startAt) ??
    (NON_APPOINTMENT_TEMPLATES.has(row.template_name as NotificationTemplateName)
      ? row.created_at
      : "");
  const timezone =
    business?.timezone ?? asString(payload.timezone) ?? "UTC";

  if (!startAt) {
    return {
      context: null,
      skipReason: "Missing appointment start timestamp in notification payload.",
    };
  }

  return {
    context: {
      appUrl,
      businessId: business?.id ?? asString(payload.businessId) ?? undefined,
      businessName,
      businessSlug: business?.slug ?? asString(payload.businessSlug) ?? undefined,
      businessLogoUrl: business?.logo_url ?? asString(payload.businessLogoUrl),
      businessEmail: business?.email ?? asString(payload.businessEmail),
      businessPhone: business?.phone ?? asString(payload.businessPhone),
      businessAddress,
      bookingCode,
      checkinToken:
        (appointment?.checkin_token as string | null | undefined) ??
        asString(payload.checkinToken) ??
        null,
      serviceName,
      priceDisplay,
      startAt,
      endAt: appointment?.end_at ?? asString(payload.endAt),
      timezone,
      status: appointment?.status ?? asString(payload.status) ?? "confirmed",
      customerName:
        appointment?.customer_name ?? asString(payload.customerName),
      customerEmail:
        appointment?.customer_email ?? asString(payload.customerEmail),
      customerPhone:
        appointment?.customer_phone ?? asString(payload.customerPhone),
      cancellationReason:
        appointment?.cancellation_reason ??
        asString(payload.cancellationReason),
      notes: appointment?.notes ?? asString(payload.notes),
      reminderWindow: asString(payload.reminderWindow) ?? undefined,
      inviteAcceptUrl: asString(payload.inviteAcceptUrl),
      inviteRole: asString(payload.inviteRole),
      inviteExpiresAt: asString(payload.inviteExpiresAt),
      paymentAmountDisplay: asString(payload.paymentAmountDisplay),
      paymentFailureReason: asString(payload.paymentFailureReason),
    },
  };
}

async function markOutboxFailed(
  admin: SupabaseClient<Database>,
  row: Tables<"notification_outbox">,
  errorMessage: string,
  maxAttempts: number,
  permanent: boolean,
  httpStatus?: number,
  provider = "resend",
  blockedByIsolation = false,
) {
  const nextRetryAt = permanent
    ? null
    : computeNextRetryIso(row.attempts, maxAttempts);
  const nowIso = new Date().toISOString();

  const [outboxRes, logRes] = await Promise.all([
    admin
      .from("notification_outbox")
      .update({
        status: "failed",
        provider,
        last_error: errorMessage.slice(0, 1000),
        next_retry_at: nextRetryAt,
        updated_at: nowIso,
      })
      .eq("id", row.id),
    admin.from("notification_delivery_logs").insert({
      outbox_id: row.id,
      idempotency_key: row.idempotency_key,
      template_name: row.template_name,
      recipient_email: row.recipient_email,
      provider,
      attempt_number: row.attempts,
      status: "failed",
      http_status: httpStatus ?? null,
      error_message: errorMessage.slice(0, 1000),
    }),
  ]);

  if (outboxRes.error) {
    console.error("[notifications] Failed updating outbox row:", outboxRes.error);
  }
  if (logRes.error) {
    console.error("[notifications] Failed writing delivery log:", logRes.error);
  }

  return {
    outboxId: row.id,
    idempotencyKey: row.idempotency_key,
    templateName: row.template_name,
    status: "failed" as const,
    attempts: row.attempts,
    retryScheduled: Boolean(nextRetryAt),
    blockedByIsolation,
    error: errorMessage,
  };
}

export async function processNotificationOutbox(options?: {
  limit?: number;
  maxAttempts?: number;
  adminClient?: SupabaseClient<Database>;
  sendEmailFn?: SendEmailFn;
  transportConfig?: ResendTransportConfig;
  appUrl?: string;
}): Promise<OutboxProcessSummary> {
  const limit = options?.limit ?? 25;
  const maxAttempts = options?.maxAttempts ?? DEFAULT_OUTBOX_MAX_ATTEMPTS;
  const admin = options?.adminClient ?? createSupabaseAdminClient();
  const sendEmailFn = options?.sendEmailFn ?? sendEmailWithResend;
  const appUrl = options?.appUrl ?? getAppBaseUrl();

  const { data: claimedRows, error: claimError } = await admin.rpc(
    "claim_notification_outbox",
    {
      p_limit: limit,
      p_max_attempts: maxAttempts,
    },
  );

  if (claimError) {
    throw claimError;
  }

  const rows = claimedRows ?? [];
  const summary: OutboxProcessSummary = {
    claimed: rows.length,
    sent: 0,
    failed: 0,
    skipped: 0,
    suppressed: 0,
    blocked: 0,
    results: [],
  };

  for (const row of rows) {
    if (!SUPPORTED_TEMPLATES.has(row.template_name as NotificationTemplateName)) {
      const result = await markOutboxFailed(
        admin,
        row,
        `Unsupported email template: ${row.template_name}`,
        maxAttempts,
        true,
      );
      summary.failed += 1;
      summary.results.push(result);
      continue;
    }

    const { context, skipReason } = await resolveContextForOutboxRow(
      row,
      admin,
      appUrl,
    );

    if (!context) {
      const result = await markOutboxFailed(
        admin,
        row,
        skipReason ?? "Unable to resolve appointment context.",
        maxAttempts,
        true,
      );
      summary.skipped += 1;
      summary.failed += 1;
      summary.results.push(result);
      continue;
    }

    const rendered = renderNotificationEmail(
      row.template_name as NotificationTemplateName,
      context,
    );

    const candidateReplyTo = row.template_name.startsWith("owner_")
      ? context.customerEmail
      : context.businessEmail;
    const safeReplyTo = isValidEmailAddress(candidateReplyTo)
      ? candidateReplyTo
      : undefined;

    const delivery = await sendEmailFn(
      {
        to: row.recipient_email,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        idempotencyKey: row.idempotency_key,
        replyTo: safeReplyTo,
      },
      options?.transportConfig,
    );

    if (delivery.ok) {
      const nowIso = new Date().toISOString();
      const isSuppressed = Boolean(
        delivery.suppressed || delivery.isolation?.suppressed,
      );
      const isolationNotice = isSuppressed
        ? "Suppressed in non-production email isolation mode"
        : null;
      const [outboxRes, logRes] = await Promise.all([
        admin
          .from("notification_outbox")
          .update({
            status: "sent",
            provider: delivery.provider ?? "resend",
            provider_message_id: delivery.messageId,
            last_error: isolationNotice,
            next_retry_at: null,
            sent_at: nowIso,
            updated_at: nowIso,
          })
          .eq("id", row.id),
        admin.from("notification_delivery_logs").insert({
          outbox_id: row.id,
          idempotency_key: row.idempotency_key,
          template_name: row.template_name,
          recipient_email: row.recipient_email,
          provider: delivery.provider ?? "resend",
          attempt_number: row.attempts,
          status: "sent",
          provider_message_id: delivery.messageId,
          http_status: delivery.httpStatus,
          error_message: isolationNotice,
        }),
      ]);

      if (outboxRes.error) {
        console.error("[notifications] Failed marking outbox sent:", outboxRes.error);
      }
      if (logRes.error) {
        console.error("[notifications] Failed writing delivery log:", logRes.error);
      }

      summary.sent += 1;
      if (isSuppressed) {
        summary.suppressed += 1;
      }
      summary.results.push({
        outboxId: row.id,
        idempotencyKey: row.idempotency_key,
        templateName: row.template_name,
        status: "sent",
        attempts: row.attempts,
        retryScheduled: false,
        suppressed: isSuppressed,
        redirectedTo: delivery.isolation?.redirectedTo ?? null,
        messageId: delivery.messageId,
      });
    } else {
      const blockedByIsolation = Boolean(delivery.blockedByIsolation);
      const result = await markOutboxFailed(
        admin,
        row,
        delivery.error,
        maxAttempts,
        delivery.permanent || !delivery.retryable,
        delivery.httpStatus,
        delivery.provider ?? "resend",
        blockedByIsolation,
      );
      summary.failed += 1;
      if (blockedByIsolation) {
        summary.blocked += 1;
      }
      summary.results.push(result);
    }
  }

  return summary;
}
