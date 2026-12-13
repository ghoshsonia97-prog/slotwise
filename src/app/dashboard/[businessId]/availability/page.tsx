import type { Metadata } from "next";
import { Suspense } from "react";
import { AvailabilityManager } from "@/components/dashboard/availability-manager";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { requireBusinessAccessPage } from "@/lib/auth/guards";

export const metadata: Metadata = {
  title: "Availability & Operating Hours",
};

async function AvailabilityPageContent({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const ctx = await requireBusinessAccessPage(
    businessId,
    `/dashboard/${businessId}/availability`,
  );

  const [hoursRes, closuresRes] = await Promise.all([
    ctx.supabase
      .from("business_hours")
      .select("day_of_week, is_closed, open_time, close_time")
      .eq("business_id", ctx.business.id)
      .order("day_of_week", { ascending: true }),
    ctx.supabase
      .from("business_closures")
      .select("id, closure_date, reason")
      .eq("business_id", ctx.business.id)
      .order("closure_date", { ascending: true }),
  ]);

  return (
    <DashboardShell
      business={ctx.business}
      membership={ctx.membership}
      memberships={ctx.memberships}
    >
      <AvailabilityManager
        businessId={ctx.business.id}
        timezone={ctx.business.timezone}
        isVerified={ctx.business.status === "active"}
        isOwner={ctx.membership.role === "owner"}
        initialHours={hoursRes.data ?? []}
        initialClosures={closuresRes.data ?? []}
      />
    </DashboardShell>
  );
}

export default function BusinessAvailabilityPage({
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
      <AvailabilityPageContent params={params} />
    </Suspense>
  );
}
