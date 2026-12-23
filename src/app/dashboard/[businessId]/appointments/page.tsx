import type { Metadata } from "next";
import { Suspense } from "react";
import { AppointmentsManager } from "@/components/dashboard/appointments-manager";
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

export const metadata: Metadata = {
  title: "Appointments",
};

const DASHBOARD_APT_BASE_COLS =
  "id, service_id, staff_id, booking_code, customer_name, customer_email, customer_phone, service_name_snapshot, price_snapshot, currency_snapshot, start_at, end_at, status, notes, cancellation_reason, checked_in_at, started_at, completed_at, cancelled_at, created_at";

const INITIAL_PAGE_SIZE = 25;

async function AppointmentsPageContent({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const ctx = await requireBusinessAccessPage(
    businessId,
    `/dashboard/${businessId}/appointments`,
  );
  const nowIso = new Date().toISOString();

  const [listRes, totalRes, upcomingRes, pendingRes, completedRes, cancelledRes] =
    await Promise.all([
      runWithPaymentColumnsFallback(
        () =>
          ctx.supabase
            .from("appointments")
            .select(
              `${DASHBOARD_APT_BASE_COLS}, checkin_token, payment_required` as "*",
              { count: "exact" },
            )
            .eq("business_id", ctx.business.id)
            .in("status", [...VISIBLE_APPOINTMENT_STATUSES])
            .or(EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER)
            .order("start_at", { ascending: false })
            .range(0, INITIAL_PAGE_SIZE - 1),
        () =>
          ctx.supabase
            .from("appointments")
            .select(DASHBOARD_APT_BASE_COLS, { count: "exact" })
            .eq("business_id", ctx.business.id)
            .in("status", [...VISIBLE_APPOINTMENT_STATUSES])
            .order("start_at", { ascending: false })
            .range(0, INITIAL_PAGE_SIZE - 1),
      ),
      countWithPaymentFilterFallback(
        () =>
          ctx.supabase
            .from("appointments")
            .select("id", { count: "exact", head: true })
            .eq("business_id", ctx.business.id)
            .in("status", [...VISIBLE_APPOINTMENT_STATUSES])
            .or(EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER),
        () =>
          ctx.supabase
            .from("appointments")
            .select("id", { count: "exact", head: true })
            .eq("business_id", ctx.business.id)
            .in("status", [...VISIBLE_APPOINTMENT_STATUSES]),
      ),
      ctx.supabase
        .from("appointments")
        .select("id", { count: "exact", head: true })
        .eq("business_id", ctx.business.id)
        .in("status", [...UPCOMING_APPOINTMENT_STATUSES])
        .gte("start_at", nowIso),
      ctx.supabase
        .from("appointments")
        .select("id", { count: "exact", head: true })
        .eq("business_id", ctx.business.id)
        .eq("status", "pending"),
      ctx.supabase
        .from("appointments")
        .select("id", { count: "exact", head: true })
        .eq("business_id", ctx.business.id)
        .eq("status", "completed"),
      countWithPaymentFilterFallback(
        () =>
          ctx.supabase
            .from("appointments")
            .select("id", { count: "exact", head: true })
            .eq("business_id", ctx.business.id)
            .eq("status", "cancelled")
            .or(EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER),
        () =>
          ctx.supabase
            .from("appointments")
            .select("id", { count: "exact", head: true })
            .eq("business_id", ctx.business.id)
            .eq("status", "cancelled"),
      ),
    ]);

  const visibleAppointments = ((listRes.data ?? []) as Array<
    NonNullable<typeof listRes.data>[number] & {
      payment_required?: boolean | null;
      checkin_token?: string | null;
    }
  >).filter((apt) => isVisibleDashboardAppointment(apt));

  const totalFilteredCount =
    typeof listRes.count === "number"
      ? listRes.count
      : visibleAppointments.length;

  return (
    <DashboardShell
      business={ctx.business}
      membership={ctx.membership}
      memberships={ctx.memberships}
    >
      <AppointmentsManager
        businessId={ctx.business.id}
        timezone={ctx.business.timezone}
        isVerified={ctx.business.status === "active"}
        initialAppointments={visibleAppointments}
        initialPagination={{
          page: 1,
          pageSize: INITIAL_PAGE_SIZE,
          totalCount: totalFilteredCount,
          totalPages: Math.max(1, Math.ceil(totalFilteredCount / INITIAL_PAGE_SIZE)),
        }}
        initialStats={{
          totalAppointments: totalRes.count ?? 0,
          upcomingAppointments: upcomingRes.count ?? 0,
          pendingAppointments: pendingRes.count ?? 0,
          completedAppointments: completedRes.count ?? 0,
          cancelledAppointments: cancelledRes.count ?? 0,
        }}
      />
    </DashboardShell>
  );
}

export default function BusinessAppointmentsPage({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-background p-6">
          <div className="mx-auto max-w-6xl space-y-4">
            <div className="h-16 w-full animate-pulse rounded-xl border border-border bg-card" />
            <div className="h-96 w-full animate-pulse rounded-xl border border-border bg-card" />
          </div>
        </div>
      }
    >
      <AppointmentsPageContent params={params} />
    </Suspense>
  );
}
