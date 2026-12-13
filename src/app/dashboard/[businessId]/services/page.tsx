import type { Metadata } from "next";
import { Suspense } from "react";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { ServicesManager } from "@/components/dashboard/services-manager";
import { requireBusinessAccessPage } from "@/lib/auth/guards";

export const metadata: Metadata = {
  title: "Services Management",
};

async function ServicesPageContent({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const ctx = await requireBusinessAccessPage(
    businessId,
    `/dashboard/${businessId}/services`,
  );

  const { data: services } = await ctx.supabase
    .from("services")
    .select("*")
    .eq("business_id", ctx.business.id)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });

  return (
    <DashboardShell
      business={ctx.business}
      membership={ctx.membership}
      memberships={ctx.memberships}
    >
      <ServicesManager
        businessId={ctx.business.id}
        isVerified={ctx.business.status === "active"}
        isOwner={ctx.membership.role === "owner"}
        initialServices={services ?? []}
      />
    </DashboardShell>
  );
}

export default function BusinessServicesPage({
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
      <ServicesPageContent params={params} />
    </Suspense>
  );
}
