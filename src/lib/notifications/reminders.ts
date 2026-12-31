import type { SupabaseClient } from "@supabase/supabase-js";
import { isValidEmailAddress } from "@/lib/email/resend";
import {
  enqueueNotificationEvent,
  processNotificationOutbox,
  type OutboxProcessSummary,
  type SendEmailFn,
} from "@/lib/notifications/outbox";
import {
  DEFAULT_BILLING_SETTINGS,
  FALLBACK_STARTER_PLAN,
  mapPlanRow,
  resolveEffectivePlan,
} from "@/lib/subscriptions/entitlements";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Database } from "@/types/database";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export interface ReminderJobSummary {
  evaluatedAt: string;
  window24hScanned: number;
  window1hScanned: number;
  enqueuedCustomer24h: number;
  enqueuedCustomer1h: number;
  enqueuedOwnerReminders: number;
  skippedDuplicates: number;
  skippedOptOutOrInvalid: number;
  outbox?: OutboxProcessSummary;
}

interface AppointmentReminderRow {
  id: string;
  business_id: string;
  customer_id: string | null;
  customer_name: string;
  customer_email: string;
  service_name_snapshot: string;
  booking_code: string;
  checkin_token: string | null;
  start_at: string;
  end_at: string;
  status: string;
}

interface BusinessPrefRow {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  email: string | null;
  timezone: string;
  status: string;
  send_customer_24h_reminder: boolean;
  send_customer_1h_reminder: boolean;
  notify_owner_upcoming_reminder: boolean;
}

async function enqueueWindowReminders(
  admin: SupabaseClient<Database>,
  windowType: "24h" | "1h",
  rangeStartIso: string,
  rangeEndIso: string,
  counters: {
    scanned: number;
    enqueuedCustomer: number;
    enqueuedOwner: number;
    duplicates: number;
    skippedOptOut: number;
  },
) {
  const { data: rawAppointments, error } = await admin
    .from("appointments")
    .select(
      "id, business_id, customer_id, customer_name, customer_email, service_name_snapshot, booking_code, checkin_token, start_at, end_at, status",
    )
    .eq("status", "confirmed")
    .gte("start_at", rangeStartIso)
    .lte("start_at", rangeEndIso)
    .order("start_at", { ascending: true })
    .limit(500);

  if (error) {
    throw error;
  }

  const appointments = (rawAppointments ?? []) as AppointmentReminderRow[];
  counters.scanned = appointments.length;
  if (appointments.length === 0) return;

  const businessIds = Array.from(
    new Set(appointments.map((a) => a.business_id)),
  );
  const customerIds = Array.from(
    new Set(
      appointments
        .map((a) => a.customer_id)
        .filter((id): id is string => Boolean(id)),
    ),
  );

  const [{ data: businesses }, { data: customerProfiles }] = await Promise.all([
    admin
      .from("businesses")
      .select(
        "id, owner_id, name, slug, email, timezone, status, send_customer_24h_reminder, send_customer_1h_reminder, notify_owner_upcoming_reminder",
      )
      .in("id", businessIds),
    customerIds.length > 0
      ? admin
          .from("profiles")
          .select("id, email_reminders_enabled")
          .in("id", customerIds)
      : Promise.resolve({ data: [] as Array<{ id: string; email_reminders_enabled: boolean }> }),
  ]);

  const bizMap = new Map<string, BusinessPrefRow>(
    ((businesses ?? []) as BusinessPrefRow[]).map((b) => [b.id, b]),
  );

  const ownerIdsNeeded = Array.from(
    new Set(
      ((businesses ?? []) as BusinessPrefRow[])
        .filter((b) => !isValidEmailAddress(b.email))
        .map((b) => b.owner_id),
    ),
  );
  const ownerEmailMap = new Map<string, string>();
  if (ownerIdsNeeded.length > 0) {
    const { data: ownerProfiles } = await admin
      .from("profiles")
      .select("id, email")
      .in("id", ownerIdsNeeded);
    for (const op of ownerProfiles ?? []) {
      if (isValidEmailAddress(op.email)) {
        ownerEmailMap.set(op.id, op.email);
      }
    }
  }

  const customerOptMap = new Map<string, boolean>(
    (customerProfiles ?? []).map((p) => [p.id, p.email_reminders_enabled]),
  );

  // Enforce automated_reminders entitlement when enforce_plan_limits is active.
  const reminderAllowedByBiz = new Map<string, boolean>();
  try {
    const billingSettingsRes = await admin
      .from("platform_billing_settings")
      .select("enforce_plan_limits")
      .eq("id", true)
      .maybeSingle();

    const enforcePlanLimits = Boolean(
      billingSettingsRes?.data?.enforce_plan_limits ??
        DEFAULT_BILLING_SETTINGS.enforce_plan_limits,
    );

    if (enforcePlanLimits && businessIds.length > 0) {
      const [plansRes, subsRes] = await Promise.all([
        admin.from("subscription_plans").select("*").eq("is_active", true),
        admin
          .from("business_subscriptions")
          .select("*")
          .in("business_id", businessIds),
      ]);
      const plans = (plansRes.data ?? []).map(mapPlanRow);
      const plansById = new Map(plans.map((p) => [p.id, p]));
      const starterPlan =
        plans.find((p) => p.slug === "starter") ?? FALLBACK_STARTER_PLAN;
      const subsByBiz = new Map(
        (subsRes.data ?? []).map((s) => [s.business_id, s]),
      );
      for (const bId of businessIds) {
        const sub = subsByBiz.get(bId) ?? null;
        const { effectivePlan } = resolveEffectivePlan({
          subscription: sub,
          plansById,
          starterPlan,
        });
        reminderAllowedByBiz.set(
          bId,
          Boolean(effectivePlan.entitlements.automated_reminders),
        );
      }
    }
  } catch {
    // Allow fallback cleanly when subscription tables are unavailable in isolated environments
  }

  for (const apt of appointments) {
    const biz = bizMap.get(apt.business_id);
    if (!biz || biz.status !== "active") {
      counters.skippedOptOut += 1;
      continue;
    }
    if (reminderAllowedByBiz.get(biz.id) === false) {
      counters.skippedOptOut += 1;
      continue;
    }

    const basePayload = {
      appointmentId: apt.id,
      businessId: biz.id,
      bookingCode: apt.booking_code,
      checkinToken: apt.checkin_token,
      businessName: biz.name,
      businessSlug: biz.slug,
      serviceName: apt.service_name_snapshot,
      startAt: apt.start_at,
      endAt: apt.end_at,
      timezone: biz.timezone,
      status: apt.status,
      customerName: apt.customer_name,
      reminderWindow: windowType,
    };

    const customerWindowEnabled =
      windowType === "24h"
        ? biz.send_customer_24h_reminder
        : biz.send_customer_1h_reminder;
    const profileAllowsReminders = apt.customer_id
      ? customerOptMap.get(apt.customer_id) !== false
      : true;

    if (customerWindowEnabled && profileAllowsReminders) {
      if (isValidEmailAddress(apt.customer_email)) {
        const res = await enqueueNotificationEvent(
          {
            idempotencyKey: `apt_reminder_${windowType}:${apt.id}`,
            recipientEmail: apt.customer_email,
            templateName: "appointment_reminder",
            payload: basePayload,
          },
          admin,
        );
        if (res.duplicate) {
          counters.duplicates += 1;
        } else if (res.enqueued) {
          counters.enqueuedCustomer += 1;
        }
      } else {
        counters.skippedOptOut += 1;
      }
    } else {
      counters.skippedOptOut += 1;
    }

    // Owner upcoming reminder alert (uses 1h window if 1h customer reminder enabled, or 24h window when owner reminders active)
    const ownerWindowMatches =
      windowType === "1h" ||
      (windowType === "24h" && !biz.send_customer_1h_reminder);
    if (biz.notify_owner_upcoming_reminder && ownerWindowMatches) {
      const ownerRecipient = isValidEmailAddress(biz.email)
        ? biz.email
        : ownerEmailMap.get(biz.owner_id) ?? null;
      if (ownerRecipient) {
        const res = await enqueueNotificationEvent(
          {
            idempotencyKey: `owner_upcoming_reminder_${windowType}:${apt.id}`,
            recipientEmail: ownerRecipient,
            templateName: "owner_upcoming_reminder",
            payload: basePayload,
          },
          admin,
        );
        if (res.duplicate) {
          counters.duplicates += 1;
        } else if (res.enqueued) {
          counters.enqueuedOwner += 1;
        }
      }
    }
  }
}

export async function runAppointmentReminderJob(options?: {
  now?: Date;
  processOutbox?: boolean;
  adminClient?: SupabaseClient<Database>;
  sendEmailFn?: SendEmailFn;
  appUrl?: string;
}): Promise<ReminderJobSummary> {
  const now = options?.now ?? new Date();
  const admin = options?.adminClient ?? createSupabaseAdminClient();

  // 24h window catches confirmed appointments starting 22h to 24h30m from now
  const start24hIso = new Date(now.getTime() + 22 * HOUR_MS).toISOString();
  const end24hIso = new Date(
    now.getTime() + 24 * HOUR_MS + 30 * MINUTE_MS,
  ).toISOString();

  // 1h window catches confirmed appointments starting 45m to 75m from now
  const start1hIso = new Date(now.getTime() + 45 * MINUTE_MS).toISOString();
  const end1hIso = new Date(now.getTime() + 75 * MINUTE_MS).toISOString();

  const stats24h = {
    scanned: 0,
    enqueuedCustomer: 0,
    enqueuedOwner: 0,
    duplicates: 0,
    skippedOptOut: 0,
  };
  const stats1h = {
    scanned: 0,
    enqueuedCustomer: 0,
    enqueuedOwner: 0,
    duplicates: 0,
    skippedOptOut: 0,
  };

  await enqueueWindowReminders(admin, "24h", start24hIso, end24hIso, stats24h);
  await enqueueWindowReminders(admin, "1h", start1hIso, end1hIso, stats1h);

  const summary: ReminderJobSummary = {
    evaluatedAt: now.toISOString(),
    window24hScanned: stats24h.scanned,
    window1hScanned: stats1h.scanned,
    enqueuedCustomer24h: stats24h.enqueuedCustomer,
    enqueuedCustomer1h: stats1h.enqueuedCustomer,
    enqueuedOwnerReminders: stats24h.enqueuedOwner + stats1h.enqueuedOwner,
    skippedDuplicates: stats24h.duplicates + stats1h.duplicates,
    skippedOptOutOrInvalid: stats24h.skippedOptOut + stats1h.skippedOptOut,
  };

  if (options?.processOutbox !== false) {
    summary.outbox = await processNotificationOutbox({
      limit: 50,
      adminClient: admin,
      sendEmailFn: options?.sendEmailFn,
      appUrl: options?.appUrl,
    });
  }

  return summary;
}
