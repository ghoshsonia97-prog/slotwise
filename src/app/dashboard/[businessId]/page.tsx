import type { Metadata } from "next";
import { Suspense } from "react";
import { BusinessOverview } from "@/components/dashboard/business-overview";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { requireBusinessAccessPage } from "@/lib/auth/guards";
import {
  EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER,
  VISIBLE_APPOINTMENT_STATUSES,
  countWithPaymentFilterFallback,
  isVisibleDashboardAppointment,
  runWithPaymentColumnsFallback,
} from "@/lib/bookings/visibility";
import { UPCOMING_APPOINTMENT_STATUSES } from "@/lib/constants/business";
import {
  addDaysToIsoDate,
  getLocalDayUtcBounds,
  getLocalIsoDate,
} from "@/lib/domain/availability";
import {
  loadBusinessEnhancedAnalytics,
  loadBusinessOperationalAnalytics,
} from "@/lib/subscriptions/analytics";
import {
  hasAnalyticsTierAccess,
  loadBusinessSubscriptionOverview,
} from "@/lib/subscriptions/entitlements";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const metadata: Metadata = {
  title: "Business Overview",
};

async function BusinessOverviewContent({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const ctx = await requireBusinessAccessPage(
    businessId,
    `/dashboard/${businessId}`,
  );
  const { supabase, business, membership, memberships } = ctx;
  const isOwner = membership.role === "owner";
  const now = new Date();
  const nowIso = now.toISOString();
  const todayDate = getLocalIsoDate(business.timezone, now);
  const { startIso: todayStartIso, endIso: todayEndIso } = getLocalDayUtcBounds(
    todayDate,
    business.timezone,
  );
  const windowStartDate = addDaysToIsoDate(todayDate, -13);
  const { startIso: chartStartIso } = getLocalDayUtcBounds(
    windowStartDate,
    business.timezone,
  );

  const [
    categoryRes,
    totalRes,
    todayRes,
    upcomingRes,
    pendingRes,
    completedRes,
    cancelledRes,
    recentChartRes,
    upcomingListRes,
    servicesRes,
    hoursRes,
    subscriptionOverview,
    enhancedAnalytics,
  ] = await Promise.all([
    business.category_id
      ? supabase
          .from("categories")
          .select("name")
          .eq("id", business.category_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    countWithPaymentFilterFallback(
      () =>
        supabase
          .from("appointments")
          .select("id", { count: "exact", head: true })
          .eq("business_id", business.id)
          .in("status", [...VISIBLE_APPOINTMENT_STATUSES])
          .or(EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER),
      () =>
        supabase
          .from("appointments")
          .select("id", { count: "exact", head: true })
          .eq("business_id", business.id)
          .in("status", [...VISIBLE_APPOINTMENT_STATUSES]),
    ),
    supabase
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("business_id", business.id)
      .in("status", [...VISIBLE_APPOINTMENT_STATUSES])
      .gte("start_at", todayStartIso)
      .lt("start_at", todayEndIso),
    supabase
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("business_id", business.id)
      .in("status", [...UPCOMING_APPOINTMENT_STATUSES])
      .gte("start_at", nowIso),
    supabase
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("business_id", business.id)
      .eq("status", "pending"),
    supabase
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("business_id", business.id)
      .eq("status", "completed"),
    countWithPaymentFilterFallback(
      () =>
        supabase
          .from("appointments")
          .select("id", { count: "exact", head: true })
          .eq("business_id", business.id)
          .eq("status", "cancelled")
          .or(EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER),
      () =>
        supabase
          .from("appointments")
          .select("id", { count: "exact", head: true })
          .eq("business_id", business.id)
          .eq("status", "cancelled"),
    ),
    runWithPaymentColumnsFallback(
      () =>
        supabase
          .from("appointments")
          .select("start_at, status, payment_required, checkin_token" as "*")
          .eq("business_id", business.id)
          .in("status", [...VISIBLE_APPOINTMENT_STATUSES])
          .gte("start_at", chartStartIso)
          .lt("start_at", todayEndIso)
          .limit(1000),
      () =>
        supabase
          .from("appointments")
          .select("start_at, status")
          .eq("business_id", business.id)
          .in("status", [...VISIBLE_APPOINTMENT_STATUSES])
          .gte("start_at", chartStartIso)
          .lt("start_at", todayEndIso)
          .limit(1000),
    ),
    supabase
      .from("appointments")
      .select(
        "id, booking_code, customer_name, customer_email, service_name_snapshot, start_at, end_at, status",
      )
      .eq("business_id", business.id)
      .in("status", [...UPCOMING_APPOINTMENT_STATUSES])
      .gte("start_at", nowIso)
      .order("start_at", { ascending: true })
      .limit(5),
    supabase
      .from("services")
      .select("id", { count: "exact", head: true })
      .eq("business_id", business.id)
      .eq("is_active", true),
    supabase
      .from("business_hours")
      .select("day_of_week, is_closed, open_time, close_time")
      .eq("business_id", business.id)
      .order("day_of_week", { ascending: true }),
    isOwner
      ? loadBusinessSubscriptionOverview(
          createSupabaseAdminClient(),
          business.id,
          business.owner_id,
          business.timezone,
        )
      : Promise.resolve(undefined),
    isOwner
      ? loadBusinessEnhancedAnalytics(supabase, business.id)
      : loadBusinessOperationalAnalytics(supabase, business.id),
  ]);

  // Aggregate real 14-day appointment rows in business timezone
  const dayBuckets = new Map<
    string,
    { active: number; completed: number; cancelled: number }
  >();
  for (let i = 0; i < 14; i++) {
    const d = addDaysToIsoDate(windowStartDate, i);
    dayBuckets.set(d, { active: 0, completed: 0, cancelled: 0 });
  }
  for (const row of recentChartRes.data ?? []) {
    if (!isVisibleDashboardAppointment(row)) continue;
    const localDate = getLocalIsoDate(
      business.timezone,
      new Date(row.start_at),
    );
    const bucket = dayBuckets.get(localDate);
    if (!bucket) continue;
    if (row.status === "completed") {
      bucket.completed += 1;
    } else if (row.status === "cancelled" || row.status === "no_show") {
      bucket.cancelled += 1;
    } else if (UPCOMING_APPOINTMENT_STATUSES.includes(row.status)) {
      bucket.active += 1;
    }
  }

  const activityChart = Array.from(dayBuckets.entries()).map(([date, counts]) => {
    const [, mm, dd] = date.split("-");
    return {
      date,
      label: `${mm}/${dd}`,
      ...counts,
    };
  });

  const analyticsLockedByPlan = Boolean(
    isOwner &&
      subscriptionOverview?.schemaReady &&
      subscriptionOverview.settings.enforce_plan_limits &&
      !hasAnalyticsTierAccess(subscriptionOverview.entitlements, "standard"),
  );

  return (
    <DashboardShell
      business={business}
      membership={membership}
      memberships={memberships}
      errorNotice={query.error}
    >
      <BusinessOverview
        business={business}
        categoryName={categoryRes.data?.name ?? null}
        isOwner={membership.role === "owner"}
        analyticsLockedByPlan={analyticsLockedByPlan}
        stats={{
          totalAppointments: totalRes.count ?? 0,
          todayAppointments: todayRes.count ?? 0,
          upcomingAppointments: upcomingRes.count ?? 0,
          pendingAppointments: pendingRes.count ?? 0,
          completedAppointments: completedRes.count ?? 0,
          cancelledAppointments: cancelledRes.count ?? 0,
          activeServices: servicesRes.count ?? 0,
        }}
        activityChart={activityChart}
        upcomingAppointments={upcomingListRes.data ?? []}
        hours={hoursRes.data ?? []}
        subscriptionOverview={subscriptionOverview}
        enhancedAnalytics={enhancedAnalytics}
      />
    </DashboardShell>
  );
}

export default function BusinessDashboardOverviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-background p-6">
          <div className="mx-auto max-w-6xl space-y-4">
            <div className="h-16 w-full animate-pulse rounded-xl border border-border bg-card" />
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
              {Array.from({ length: 5 }).map((_, i) => (
                <div
                  key={i}
                  className="h-24 animate-pulse rounded-xl border border-border bg-card"
                />
              ))}
            </div>
          </div>
        </div>
      }
    >
      <BusinessOverviewContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}
