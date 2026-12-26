import {
  EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER,
  isVisibleDashboardAppointment,
  runWithPaymentColumnsFallback,
} from "@/lib/bookings/visibility";
import { UPCOMING_APPOINTMENT_STATUSES } from "@/lib/constants/business";
import { asPaymentAdminBridge } from "@/lib/payments/types";
import { isSubscriptionBillingEnabled } from "@/schemas/server-env";
import {
  DEFAULT_BILLING_SETTINGS,
  isSubscriptionSchemaMissingError,
  mapPlanRow,
} from "@/lib/subscriptions/entitlements";
import type {
  AdminSaasOverviewMetrics,
  BusinessEnhancedAnalytics,
  PlatformBillingSettingsRecord,
} from "@/lib/subscriptions/types";
import type { Database } from "@/types/database";
import type { SupabaseClient } from "@supabase/supabase-js";

function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, 1)));
}

function buildRecentMonthKeys(monthsCount: number, now: Date = new Date()): string[] {
  const keys: string[] = [];
  for (let i = monthsCount - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    keys.push(d.toISOString().slice(0, 7));
  }
  return keys;
}

async function loadAppointmentsAnalyticsInternal(
  client: SupabaseClient<Database>,
  businessId: string,
  includeFinancials: boolean,
): Promise<BusinessEnhancedAnalytics> {
  const now = new Date();
  const nowMs = now.getTime();
  const monthKeys = buildRecentMonthKeys(6, now);
  const firstMonthStart = `${monthKeys[0]}-01T00:00:00.000Z`;

  const appointmentsQueryPromise = includeFinancials
    ? runWithPaymentColumnsFallback(
        () =>
          client
            .from("appointments")
            .select(
              "id, customer_id, customer_email, service_name_snapshot, price_snapshot, currency_snapshot, start_at, status, payment_required, checkin_token" as "*",
            )
            .eq("business_id", businessId)
            .order("start_at", { ascending: true })
            .limit(2000),
        () =>
          client
            .from("appointments")
            .select(
              "id, customer_id, customer_email, service_name_snapshot, price_snapshot, currency_snapshot, start_at, status",
            )
            .eq("business_id", businessId)
            .order("start_at", { ascending: true })
            .limit(2000),
      )
    : runWithPaymentColumnsFallback(
        () =>
          client
            .from("appointments")
            .select(
              "id, customer_id, customer_email, service_name_snapshot, start_at, status, payment_required, checkin_token" as "*",
            )
            .eq("business_id", businessId)
            .order("start_at", { ascending: true })
            .limit(2000),
        () =>
          client
            .from("appointments")
            .select(
              "id, customer_id, customer_email, service_name_snapshot, start_at, status",
            )
            .eq("business_id", businessId)
            .order("start_at", { ascending: true })
            .limit(2000),
      );

  const paymentOrdersPromise = includeFinancials
    ? asPaymentAdminBridge(client)
        .from("payment_orders")
        .select(
          "id, appointment_id, status, captured_amount_subunits, currency, captured_currency, refund_status, refund_amount_subunits, created_at",
        )
        .eq("business_id", businessId)
        .order("created_at", { ascending: false })
        .limit(2000)
    : Promise.resolve({ data: null, error: null });

  const [appointmentsRes, paymentOrdersRes] = await Promise.all([
    appointmentsQueryPromise,
    paymentOrdersPromise,
  ]);

  const rawAppts = ((appointmentsRes.data ?? []) as Array<{
    id: string;
    customer_id: string | null;
    customer_email: string;
    service_name_snapshot: string;
    price_snapshot?: number;
    currency_snapshot?: string;
    start_at: string;
    status: string;
    payment_required?: boolean | null;
    checkin_token?: string | null;
  }>).filter((row) => isVisibleDashboardAppointment(row));

  const customerSeenCounts = new Map<string, number>();
  const serviceMap = new Map<
    string,
    { bookings: number; completed: number; bookedAmountSubunits: number; currency: string }
  >();
  const monthBuckets = new Map<
    string,
    {
      total: number;
      completed: number;
      cancelled: number;
      bookedSubunits: number;
      collectedSubunits: number;
      refundedSubunits: number;
    }
  >();

  for (const k of monthKeys) {
    monthBuckets.set(k, {
      total: 0,
      completed: 0,
      cancelled: 0,
      bookedSubunits: 0,
      collectedSubunits: 0,
      refundedSubunits: 0,
    });
  }

  let totalAppointments = 0;
  let completedAppointments = 0;
  let cancelledAppointments = 0;
  let upcomingAppointments = 0;
  let bookedRevenueSubunits = 0;
  let defaultCurrency = "INR";

  for (const apt of rawAppts) {
    totalAppointments += 1;
    if (includeFinancials) {
      defaultCurrency = (apt.currency_snapshot || "INR").toUpperCase();
    }
    const customerKey = apt.customer_id
      ? `uid:${apt.customer_id}`
      : `email:${apt.customer_email.trim().toLowerCase()}`;
    customerSeenCounts.set(customerKey, (customerSeenCounts.get(customerKey) ?? 0) + 1);

    const isCancelled = apt.status === "cancelled" || apt.status === "no_show";
    const isCompleted = apt.status === "completed";
    const isUpcoming =
      UPCOMING_APPOINTMENT_STATUSES.includes(apt.status as never) &&
      new Date(apt.start_at).getTime() >= nowMs;

    if (isCompleted) completedAppointments += 1;
    if (isCancelled) cancelledAppointments += 1;
    if (isUpcoming) upcomingAppointments += 1;

    const aptSubunits = includeFinancials
      ? Math.round(Number(apt.price_snapshot ?? 0) * 100)
      : 0;
    if (includeFinancials && !isCancelled) {
      bookedRevenueSubunits += aptSubunits;
    }

    const svcEntry = serviceMap.get(apt.service_name_snapshot) ?? {
      bookings: 0,
      completed: 0,
      bookedAmountSubunits: 0,
      currency: defaultCurrency,
    };
    svcEntry.bookings += 1;
    if (isCompleted) svcEntry.completed += 1;
    if (includeFinancials && !isCancelled) {
      svcEntry.bookedAmountSubunits += aptSubunits;
    }
    serviceMap.set(apt.service_name_snapshot, svcEntry);

    const ym = apt.start_at.slice(0, 7);
    const mb = monthBuckets.get(ym);
    if (mb && apt.start_at >= firstMonthStart) {
      mb.total += 1;
      if (isCompleted) mb.completed += 1;
      if (isCancelled) mb.cancelled += 1;
      if (includeFinancials && !isCancelled) {
        mb.bookedSubunits += aptSubunits;
      }
    }
  }

  let newCustomers = 0;
  let repeatCustomers = 0;
  for (const cnt of customerSeenCounts.values()) {
    if (cnt <= 1) newCustomers += 1;
    else repeatCustomers += 1;
  }

  const servicePopularity = Array.from(serviceMap.entries())
    .map(([serviceName, val]) =>
      includeFinancials
        ? { serviceName, ...val }
        : {
            serviceName,
            bookings: val.bookings,
            completed: val.completed,
          },
    )
    .sort((a, b) => b.bookings - a.bookings)
    .slice(0, 6);

  const monthlyTrends = monthKeys.map((month) => {
    const b = monthBuckets.get(month)!;
    return {
      month,
      label: formatMonthLabel(month),
      total: b.total,
      completed: b.completed,
      cancelled: b.cancelled,
    };
  });

  if (!includeFinancials) {
    return {
      totalAppointments,
      completedAppointments,
      cancelledAppointments,
      upcomingAppointments,
      newCustomers,
      repeatCustomers,
      servicePopularity,
      monthlyTrends,
      revenue: null,
    };
  }

  const ordersMissing = isSubscriptionSchemaMissingError(paymentOrdersRes.error);
  const rawOrders = ordersMissing
    ? []
    : ((paymentOrdersRes.data ?? []) as Array<{
        id: string;
        appointment_id: string;
        status: string;
        captured_amount_subunits: number | null;
        currency: string;
        captured_currency: string | null;
        refund_status: string;
        refund_amount_subunits: number | null;
        created_at: string;
      }>);

  let collectedRevenueSubunits = 0;
  let refundedRevenueSubunits = 0;
  let successfulPaymentsCount = 0;
  let refundedPaymentsCount = 0;
  let paymentCurrency = defaultCurrency;

  for (const o of rawOrders) {
    if (o.status === "captured" && o.captured_amount_subunits !== null) {
      successfulPaymentsCount += 1;
      const cap = Number(o.captured_amount_subunits);
      collectedRevenueSubunits += cap;
      paymentCurrency = (o.captured_currency ?? o.currency ?? defaultCurrency).toUpperCase();
      const mb = monthBuckets.get(o.created_at.slice(0, 7));
      if (mb) mb.collectedSubunits += cap;
    }
    if (
      (o.refund_status === "refund_processed" ||
        o.refund_status === "refund_partially_processed") &&
      o.refund_amount_subunits !== null
    ) {
      refundedPaymentsCount += 1;
      const ref = Number(o.refund_amount_subunits);
      refundedRevenueSubunits += ref;
      const mb = monthBuckets.get(o.created_at.slice(0, 7));
      if (mb) mb.refundedSubunits += ref;
    }
  }

  const monthlyRevenueTrends = monthKeys.map((month) => {
    const b = monthBuckets.get(month)!;
    return {
      month,
      label: formatMonthLabel(month),
      bookedSubunits: b.bookedSubunits,
      collectedSubunits: b.collectedSubunits,
      refundedSubunits: b.refundedSubunits,
    };
  });

  return {
    totalAppointments,
    completedAppointments,
    cancelledAppointments,
    upcomingAppointments,
    newCustomers,
    repeatCustomers,
    servicePopularity,
    monthlyTrends,
    revenue: {
      hasVerifiedPayments: rawOrders.length > 0,
      currency: paymentCurrency,
      bookedRevenueSubunits,
      collectedRevenueSubunits,
      refundedRevenueSubunits,
      outstandingRevenueSubunits: Math.max(
        0,
        bookedRevenueSubunits - collectedRevenueSubunits,
      ),
      successfulPaymentsCount,
      refundedPaymentsCount,
      monthlyRevenueTrends,
    },
  };
}

/**
 * Computes non-financial operational analytics (appointment volume, service
 * popularity counts, and customer repeat counts) without querying payment_orders
 * or appointment pricing snapshots. Safe for Staff dashboard views.
 */
export async function loadBusinessOperationalAnalytics(
  client: SupabaseClient<Database>,
  businessId: string,
): Promise<BusinessEnhancedAnalytics> {
  return loadAppointmentsAnalyticsInternal(client, businessId, false);
}

/**
 * Computes real business performance & customer analytics, strictly separating
 * Booked Revenue (appointment price snapshots) from verified Collected and Refunded
 * payment_orders amounts. Owner-only when financial telemetry is included.
 */
export async function loadBusinessEnhancedAnalytics(
  client: SupabaseClient<Database>,
  businessId: string,
): Promise<BusinessEnhancedAnalytics> {
  return loadAppointmentsAnalyticsInternal(client, businessId, true);
}

export function calculateSubscriptionMetricsFromRows(params: {
  businesses: Array<{ id: string; status: string; created_at: string }>;
  subscriptions: Array<{
    business_id: string;
    plan_id: string;
    billing_interval: string;
    status: string;
    created_at: string;
  }>;
  plans: Array<{
    id: string;
    slug: string;
    name: string;
    monthly_price_subunits: number;
    annual_price_subunits: number;
    currency: string;
  }>;
  paidInvoices: Array<{
    amount_subunits: number;
    paid_at: string | null;
    currency: string;
  }>;
  trialHistoryCount: number;
  referralsCount: number;
  referralConversions: Array<{ status: string }>;
  now?: Date;
}) {
  const now = params.now ?? new Date();
  const currentMonthPrefix = now.toISOString().slice(0, 7);
  const plansById = new Map(params.plans.map((p) => [p.id, p]));
  const monthKeys = buildRecentMonthKeys(6, now);
  const regMap = new Map<string, number>(monthKeys.map((k) => [k, 0]));

  let activeBusinesses = 0;
  for (const b of params.businesses) {
    if (b.status === "active") activeBusinesses += 1;
    const ym = b.created_at.slice(0, 7);
    if (regMap.has(ym)) regMap.set(ym, (regMap.get(ym) ?? 0) + 1);
  }

  let trialBusinesses = 0;
  let paidSubscribers = 0;
  let cancelledSubscriptions = 0;
  let expiredSubscriptions = 0;
  let pastDueSubscriptions = 0;
  let incompleteSubscriptions = 0;
  let mrrSubunits = 0;
  let currency = "INR";

  const distMap = new Map<
    string,
    { planSlug: string; planName: string; count: number; mrrSubunits: number }
  >();
  for (const p of params.plans) {
    distMap.set(p.id, {
      planSlug: p.slug,
      planName: p.name,
      count: 0,
      mrrSubunits: 0,
    });
    currency = p.currency || currency;
  }

  for (const s of params.subscriptions) {
    const plan = plansById.get(s.plan_id);
    if (s.status === "trialing") trialBusinesses += 1;
    else if (s.status === "cancelled") cancelledSubscriptions += 1;
    else if (s.status === "expired") expiredSubscriptions += 1;
    else if (s.status === "past_due") pastDueSubscriptions += 1;
    else if (s.status === "incomplete") incompleteSubscriptions += 1;

    const monthlyNormalized =
      plan && plan.monthly_price_subunits > 0
        ? s.billing_interval === "annual"
          ? Math.round(plan.annual_price_subunits / 12)
          : plan.monthly_price_subunits
        : 0;

    if (s.status === "active" && monthlyNormalized > 0) {
      paidSubscribers += 1;
      mrrSubunits += monthlyNormalized;
    }

    if (plan) {
      const bucket = distMap.get(plan.id);
      if (bucket) {
        bucket.count += 1;
        if (s.status === "active") {
          bucket.mrrSubunits += monthlyNormalized;
        }
      }
    }
  }

  let monthlySubscriptionRevenueSubunits = 0;
  for (const inv of params.paidInvoices) {
    if (inv.paid_at && inv.paid_at.slice(0, 7) === currentMonthPrefix) {
      monthlySubscriptionRevenueSubunits += Number(inv.amount_subunits);
    }
  }

  const conversionDenominator = Math.max(
    params.trialHistoryCount,
    paidSubscribers + trialBusinesses,
  );
  const conversionRatePercent =
    conversionDenominator > 0
      ? Number(((paidSubscribers / conversionDenominator) * 100).toFixed(1))
      : 0;

  const churnDenominator =
    paidSubscribers + cancelledSubscriptions + expiredSubscriptions;
  const churnRatePercent =
    churnDenominator > 0
      ? Number(
          (
            ((cancelledSubscriptions + expiredSubscriptions) / churnDenominator) *
            100
          ).toFixed(1),
        )
      : 0;

  let activatedReferrals = 0;
  let convertedPaidReferrals = 0;
  for (const rc of params.referralConversions) {
    if (rc.status === "activated" || rc.status === "converted_paid") {
      activatedReferrals += 1;
    }
    if (rc.status === "converted_paid") {
      convertedPaidReferrals += 1;
    }
  }

  return {
    summary: {
      totalBusinesses: params.businesses.length,
      activeBusinesses,
      trialBusinesses,
      paidSubscribers,
      cancelledSubscriptions,
      expiredSubscriptions,
      pastDueSubscriptions,
      incompleteSubscriptions,
      mrrSubunits,
      arrSubunits: mrrSubunits * 12,
      monthlySubscriptionRevenueSubunits,
      conversionRatePercent,
      churnRatePercent,
      currency,
    },
    planDistribution: Array.from(distMap.values()),
    registrationTrends: monthKeys.map((month) => ({
      month,
      label: formatMonthLabel(month),
      registrations: regMap.get(month) ?? 0,
    })),
    referralSummary: {
      totalReferralCodes: params.referralsCount,
      totalReferredRegistrations: params.referralConversions.length,
      activatedReferrals,
      convertedPaidReferrals,
    },
  };
}

export async function loadAdminSaasOverview(
  adminClient: SupabaseClient<Database>,
): Promise<AdminSaasOverviewMetrics> {
  const billingEnabled = isSubscriptionBillingEnabled();
  const [
    settingsRes,
    businessesRes,
    plansRes,
    subsRes,
    paidInvoicesRes,
    trialsCountRes,
    referralsCountRes,
    conversionsRes,
  ] = await Promise.all([
    adminClient
      .from("platform_billing_settings")
      .select("default_trial_days, grace_period_days, enforce_plan_limits")
      .eq("id", true)
      .maybeSingle(),
    adminClient.from("businesses").select("id, status, created_at").limit(5000),
    adminClient
      .from("subscription_plans")
      .select("*")
      .order("sort_order", { ascending: true }),
    adminClient
      .from("business_subscriptions")
      .select("business_id, plan_id, billing_interval, status, created_at")
      .limit(5000),
    adminClient
      .from("subscription_invoices")
      .select("amount_subunits, paid_at, currency")
      .eq("status", "paid")
      .limit(5000),
    adminClient
      .from("owner_trial_history")
      .select("owner_id", { count: "exact", head: true }),
    adminClient
      .from("business_referrals")
      .select("id", { count: "exact", head: true }),
    adminClient.from("referral_conversions").select("status").limit(5000),
  ]);

  if (
    isSubscriptionSchemaMissingError(settingsRes.error) ||
    isSubscriptionSchemaMissingError(plansRes.error) ||
    isSubscriptionSchemaMissingError(subsRes.error)
  ) {
    const empty = calculateSubscriptionMetricsFromRows({
      businesses: businessesRes.data ?? [],
      subscriptions: [],
      plans: [],
      paidInvoices: [],
      trialHistoryCount: 0,
      referralsCount: 0,
      referralConversions: [],
    });
    return {
      schemaReady: false,
      billingEnabled,
      settings: DEFAULT_BILLING_SETTINGS,
      ...empty,
    };
  }

  const settings: PlatformBillingSettingsRecord = settingsRes.data
    ? {
        default_trial_days: Number(settingsRes.data.default_trial_days),
        grace_period_days: Number(settingsRes.data.grace_period_days),
        enforce_plan_limits: Boolean(settingsRes.data.enforce_plan_limits),
      }
    : DEFAULT_BILLING_SETTINGS;

  const plans = (plansRes.data ?? []).map(mapPlanRow);
  const computed = calculateSubscriptionMetricsFromRows({
    businesses: businessesRes.data ?? [],
    subscriptions: subsRes.data ?? [],
    plans,
    paidInvoices: paidInvoicesRes.data ?? [],
    trialHistoryCount: trialsCountRes.count ?? 0,
    referralsCount: referralsCountRes.count ?? 0,
    referralConversions: conversionsRes.data ?? [],
  });

  return {
    schemaReady: true,
    billingEnabled,
    settings,
    ...computed,
  };
}

export { EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER };
