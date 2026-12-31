import {
  getLocalIsoDate,
  localMinutesToUtcDate,
} from "@/lib/domain/availability";
import { isSubscriptionBillingEnabled } from "@/schemas/server-env";
import type {
  AnalyticsTier,
  BusinessSubscriptionOverview,
  BusinessSubscriptionRecord,
  PlanEntitlements,
  PlatformBillingSettingsRecord,
  SubscriptionInvoiceRecord,
  SubscriptionPlanRecord,
} from "@/lib/subscriptions/types";
import type { Database, SubscriptionStatus } from "@/types/database";
import type { SupabaseClient } from "@supabase/supabase-js";

export const DEFAULT_BILLING_SETTINGS: PlatformBillingSettingsRecord = {
  default_trial_days: 14,
  grace_period_days: 3,
  enforce_plan_limits: false,
};

export const FALLBACK_STARTER_ENTITLEMENTS: PlanEntitlements = {
  max_monthly_appointments: 50,
  max_staff_members: 1,
  analytics_tier: "basic",
  custom_branding: false,
  automated_reminders: false,
  priority_support: false,
};

export const FALLBACK_STARTER_PLAN: SubscriptionPlanRecord = {
  id: "fallback-starter",
  slug: "starter",
  name: "Starter",
  description:
    "Essential scheduling for solo practitioners and newly launching businesses.",
  monthly_price_subunits: 0,
  annual_price_subunits: 0,
  currency: "INR",
  is_public: true,
  is_active: true,
  is_custom_starting_at: false,
  sort_order: 1,
  features: [
    "One verified business storefront (/b/your-slug)",
    "Up to 50 appointments per month",
    "Basic appointment and customer management",
    "Standard booking activity dashboard",
    "1 owner/staff calendar",
  ],
  entitlements: FALLBACK_STARTER_ENTITLEMENTS,
};

export function isSubscriptionSchemaMissingError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  return (
    error.code === "42P01" ||
    error.code === "42703" ||
    error.code === "PGRST205" ||
    error.code === "42883"
  );
}

export function normalizePlanEntitlements(raw: unknown): PlanEntitlements {
  const obj =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const tierRaw = String(obj.analytics_tier ?? "basic");
  const analytics_tier: AnalyticsTier =
    tierRaw === "standard" || tierRaw === "advanced" || tierRaw === "custom"
      ? tierRaw
      : "basic";

  const maxApptRaw = obj.max_monthly_appointments;
  const max_monthly_appointments =
    maxApptRaw === null || maxApptRaw === undefined
      ? null
      : Number.isFinite(Number(maxApptRaw)) && Number(maxApptRaw) > 0
        ? Math.floor(Number(maxApptRaw))
        : null;

  const maxStaffRaw = obj.max_staff_members;
  const max_staff_members =
    maxStaffRaw === null || maxStaffRaw === undefined
      ? null
      : Number.isFinite(Number(maxStaffRaw)) && Number(maxStaffRaw) > 0
        ? Math.floor(Number(maxStaffRaw))
        : null;

  return {
    max_monthly_appointments,
    max_staff_members,
    analytics_tier,
    custom_branding: Boolean(obj.custom_branding),
    automated_reminders: Boolean(obj.automated_reminders),
    priority_support: Boolean(obj.priority_support),
  };
}

export function mapPlanRow(
  row: Database["public"]["Tables"]["subscription_plans"]["Row"],
): SubscriptionPlanRecord {
  const features = Array.isArray(row.features)
    ? row.features.map((item) => String(item))
    : [];
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    monthly_price_subunits: Number(row.monthly_price_subunits),
    annual_price_subunits: Number(row.annual_price_subunits),
    currency: row.currency,
    is_public: Boolean(row.is_public),
    is_active: Boolean(row.is_active),
    is_custom_starting_at: Boolean(row.is_custom_starting_at),
    sort_order: Number(row.sort_order),
    features,
    entitlements: normalizePlanEntitlements(row.entitlements),
  };
}

export function resolveTrialDaysRemaining(
  subscription: Pick<
    BusinessSubscriptionRecord,
    "status" | "trial_ends_at"
  > | null,
  nowMs: number = Date.now(),
): number | null {
  if (!subscription || subscription.status !== "trialing" || !subscription.trial_ends_at) {
    return null;
  }
  const endMs = new Date(subscription.trial_ends_at).getTime();
  if (!Number.isFinite(endMs) || endMs <= nowMs) {
    return 0;
  }
  return Math.ceil((endMs - nowMs) / (24 * 60 * 60 * 1000));
}

export function isSubscriptionInGracePeriod(
  subscription: Pick<
    BusinessSubscriptionRecord,
    "status" | "grace_ends_at"
  > | null,
  nowMs: number = Date.now(),
): boolean {
  if (!subscription || subscription.status !== "past_due" || !subscription.grace_ends_at) {
    return false;
  }
  const graceMs = new Date(subscription.grace_ends_at).getTime();
  return Number.isFinite(graceMs) && graceMs > nowMs;
}

/**
 * Resolves the active effective plan & entitlements from verified DB records.
 * Expired, incomplete, or expired-past-due subscriptions fall back cleanly to Starter
 * while never modifying or deleting existing appointment/customer data.
 */
export function resolveEffectivePlan(params: {
  subscription: BusinessSubscriptionRecord | null;
  plansById: Map<string, SubscriptionPlanRecord>;
  starterPlan: SubscriptionPlanRecord;
  nowMs?: number;
}): { effectivePlan: SubscriptionPlanRecord; inGracePeriod: boolean } {
  const { subscription, plansById, starterPlan, nowMs = Date.now() } = params;
  if (!subscription) {
    return { effectivePlan: starterPlan, inGracePeriod: false };
  }

  const assignedPlan = plansById.get(subscription.plan_id) ?? starterPlan;

  if (subscription.status === "trialing") {
    if (
      subscription.trial_ends_at &&
      new Date(subscription.trial_ends_at).getTime() <= nowMs
    ) {
      return { effectivePlan: starterPlan, inGracePeriod: false };
    }
    return { effectivePlan: assignedPlan, inGracePeriod: false };
  }

  if (subscription.status === "active") {
    if (
      subscription.current_period_end &&
      new Date(subscription.current_period_end).getTime() <= nowMs
    ) {
      return { effectivePlan: starterPlan, inGracePeriod: false };
    }
    return { effectivePlan: assignedPlan, inGracePeriod: false };
  }

  if (subscription.status === "cancelled") {
    if (
      subscription.cancel_at_period_end &&
      subscription.current_period_end &&
      new Date(subscription.current_period_end).getTime() > nowMs
    ) {
      return { effectivePlan: assignedPlan, inGracePeriod: false };
    }
    return { effectivePlan: starterPlan, inGracePeriod: false };
  }

  if (subscription.status === "past_due") {
    const inGrace = isSubscriptionInGracePeriod(subscription, nowMs);
    return {
      effectivePlan: inGrace ? assignedPlan : starterPlan,
      inGracePeriod: inGrace,
    };
  }

  // incomplete | expired -> Starter capabilities only
  return { effectivePlan: starterPlan, inGracePeriod: false };
}

export function canTransitionSubscriptionStatus(
  fromStatus: SubscriptionStatus,
  toStatus: SubscriptionStatus,
): boolean {
  if (fromStatus === toStatus) return true;
  const matrix: Record<SubscriptionStatus, SubscriptionStatus[]> = {
    trialing: ["active", "cancelled", "expired", "incomplete"],
    active: ["past_due", "cancelled", "expired", "incomplete"],
    past_due: ["active", "cancelled", "expired"],
    cancelled: ["active", "expired", "incomplete", "trialing"],
    expired: ["active", "incomplete", "trialing"],
    incomplete: ["active", "cancelled", "expired", "trialing"],
  };
  return matrix[fromStatus]?.includes(toStatus) ?? false;
}

export function evaluateMonthlyAppointmentQuota(params: {
  entitlements: PlanEntitlements;
  monthlyAppointments: number;
  enforcePlanLimits: boolean;
}): { allowed: boolean; limit: number | null; remaining: number | null } {
  const limit = params.entitlements.max_monthly_appointments;
  if (limit === null) {
    return { allowed: true, limit: null, remaining: null };
  }
  const remaining = Math.max(0, limit - params.monthlyAppointments);
  if (!params.enforcePlanLimits) {
    return { allowed: true, limit, remaining };
  }
  return {
    allowed: params.monthlyAppointments < limit,
    limit,
    remaining,
  };
}

export function evaluateStaffSeatQuota(params: {
  entitlements: PlanEntitlements;
  activeStaffCount: number;
  enforcePlanLimits: boolean;
}): { allowed: boolean; limit: number | null; remaining: number | null } {
  const limit = params.entitlements.max_staff_members;
  if (limit === null) {
    return { allowed: true, limit: null, remaining: null };
  }
  const remaining = Math.max(0, limit - params.activeStaffCount);
  if (!params.enforcePlanLimits) {
    return { allowed: true, limit, remaining };
  }
  return {
    allowed: params.activeStaffCount < limit,
    limit,
    remaining,
  };
}

export function hasAnalyticsTierAccess(
  entitlements: PlanEntitlements,
  requiredTier: AnalyticsTier,
): boolean {
  const order: Record<AnalyticsTier, number> = {
    basic: 0,
    standard: 1,
    advanced: 2,
    custom: 3,
  };
  return order[entitlements.analytics_tier] >= order[requiredTier];
}

export { formatInrSubunits } from "@/lib/subscriptions/formatters";

export async function loadBusinessSubscriptionOverview(
  adminClient: SupabaseClient<Database>,
  businessId: string,
  ownerId: string,
  businessTimezone: string = "UTC",
): Promise<BusinessSubscriptionOverview> {
  const billingEnabled = isSubscriptionBillingEnabled();
  const now = new Date();
  const localToday = getLocalIsoDate(businessTimezone, now);
  const monthStartIso =
    localMinutesToUtcDate(
      `${localToday.slice(0, 7)}-01`,
      0,
      businessTimezone,
    )?.toISOString() ?? `${localToday.slice(0, 7)}-01T00:00:00.000Z`;

  const [
    settingsRes,
    plansRes,
    subRes,
    trialRes,
    invoicesRes,
    monthlyApptsRes,
    activeStaffRes,
  ] = await Promise.all([
    adminClient
      .from("platform_billing_settings")
      .select("default_trial_days, grace_period_days, enforce_plan_limits")
      .eq("id", true)
      .maybeSingle(),
    adminClient
      .from("subscription_plans")
      .select("*")
      .eq("is_active", true)
      .order("sort_order", { ascending: true }),
    adminClient
      .from("business_subscriptions")
      .select(
        "id, business_id, owner_id, plan_id, pending_plan_id, billing_interval, status, trial_starts_at, trial_ends_at, current_period_start, current_period_end, grace_ends_at, cancel_at_period_end, cancelled_at, expired_at, provider, created_at, updated_at",
      )
      .eq("business_id", businessId)
      .maybeSingle(),
    adminClient
      .from("owner_trial_history")
      .select("owner_id")
      .eq("owner_id", ownerId)
      .maybeSingle(),
    adminClient
      .from("subscription_invoices")
      .select(
        "id, invoice_number, business_id, subscription_id, plan_id, billing_interval, amount_subunits, currency, status, issued_at, paid_at, period_start, period_end",
      )
      .eq("business_id", businessId)
      .order("issued_at", { ascending: false })
      .limit(25),
    adminClient
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("business_id", businessId)
      .gte("created_at", monthStartIso)
      .neq("status", "cancelled"),
    adminClient
      .from("business_members")
      .select("id", { count: "exact", head: true })
      .eq("business_id", businessId)
      .eq("is_active", true),
  ]);

  if (
    isSubscriptionSchemaMissingError(settingsRes.error) ||
    isSubscriptionSchemaMissingError(plansRes.error) ||
    isSubscriptionSchemaMissingError(subRes.error)
  ) {
    return {
      schemaReady: false,
      billingEnabled,
      settings: DEFAULT_BILLING_SETTINGS,
      subscription: null,
      effectivePlan: FALLBACK_STARTER_PLAN,
      pendingPlan: null,
      allPlans: [FALLBACK_STARTER_PLAN],
      trialEligibleForOwner: false,
      trialDaysRemaining: null,
      inGracePeriod: false,
      usage: {
        monthlyAppointments: monthlyApptsRes.count ?? 0,
        activeStaffCount: activeStaffRes.count ?? 1,
      },
      entitlements: FALLBACK_STARTER_ENTITLEMENTS,
      invoices: [],
    };
  }

  const settings: PlatformBillingSettingsRecord = settingsRes.data
    ? {
        default_trial_days: Number(settingsRes.data.default_trial_days),
        grace_period_days: Number(settingsRes.data.grace_period_days),
        enforce_plan_limits: Boolean(settingsRes.data.enforce_plan_limits),
      }
    : DEFAULT_BILLING_SETTINGS;

  const catalogPlans = (plansRes.data ?? []).map(mapPlanRow);
  const plansById = new Map(catalogPlans.map((p) => [p.id, p]));
  const starterPlan =
    catalogPlans.find((p) => p.slug === "starter") ?? FALLBACK_STARTER_PLAN;
  const publicPlans = catalogPlans.filter((p) => p.is_public && p.is_active);

  const subscription = (subRes.data ?? null) as BusinessSubscriptionRecord | null;
  const { effectivePlan, inGracePeriod } = resolveEffectivePlan({
    subscription,
    plansById,
    starterPlan,
    nowMs: now.getTime(),
  });
  const pendingPlan =
    subscription?.pending_plan_id
      ? (plansById.get(subscription.pending_plan_id) ?? null)
      : null;

  return {
    schemaReady: true,
    billingEnabled,
    settings,
    subscription,
    effectivePlan,
    pendingPlan,
    allPlans: publicPlans,
    trialEligibleForOwner: !trialRes.data,
    trialDaysRemaining: resolveTrialDaysRemaining(subscription, now.getTime()),
    inGracePeriod,
    usage: {
      monthlyAppointments: monthlyApptsRes.count ?? 0,
      activeStaffCount: activeStaffRes.count ?? 1,
    },
    entitlements: effectivePlan.entitlements,
    invoices: (invoicesRes.data ?? []) as SubscriptionInvoiceRecord[],
  };
}
