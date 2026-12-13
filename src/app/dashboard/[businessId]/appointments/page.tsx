import type { Metadata } from "next";
import { Suspense } from "react";
import { AppointmentsManager } from "@/components/dashboard/appointments-manager";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { requireBusinessAccessPage } from "@/lib/auth/guards";
import { UPCOMING_APPOINTMENT_STATUSES } from "@/lib/constants/business";

export const metadata: Metadata = {
  title: "Appointments",
};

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
      ctx.supabase
        .from("appointments")
        .select(
          "id, booking_code, customer_name, customer_email, customer_phone, service_name_snapshot, price_snapshot, currency_snapshot, start_at, end_at, status, notes, cancellation_reason, checked_in_at, started_at, completed_at, cancelled_at, created_at",
        )
        .eq("business_id", ctx.business.id)
        .order("start_at", { ascending: false })
        .limit(100),
      ctx.supabase
        .from("appointments")
        .select("id", { count: "exact", head: true })
        .eq("business_id", ctx.business.id),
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
      ctx.supabase
        .from("appointments")
        .select("id", { count: "exact", head: true })
        .eq("business_id", ctx.business.id)
        .eq("status", "cancelled"),
    ]);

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
        initialAppointments={listRes.data ?? []}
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
