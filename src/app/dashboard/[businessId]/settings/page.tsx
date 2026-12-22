import type { Metadata } from "next";
import { Suspense } from "react";
import { BusinessSettingsForm } from "@/components/dashboard/business-settings-form";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { RazorpayPaymentsPanel } from "@/components/dashboard/razorpay-payments-panel";
import { requireBusinessAccessPage } from "@/lib/auth/guards";

export const metadata: Metadata = {
  title: "Business Profile & Settings",
};

async function BusinessSettingsContent({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const ctx = await requireBusinessAccessPage(
    businessId,
    `/dashboard/${businessId}/settings`,
  );

  const { data: categories } = await ctx.supabase
    .from("categories")
    .select("id, name, slug")
    .eq("is_active", true)
    .order("sort_order", { ascending: true });

  return (
    <DashboardShell
      business={ctx.business}
      membership={ctx.membership}
      memberships={ctx.memberships}
    >
      <div className="space-y-6">
        <BusinessSettingsForm
          business={ctx.business}
          categories={categories ?? []}
          isOwner={ctx.membership.role === "owner"}
        />
        <RazorpayPaymentsPanel
          businessId={ctx.business.id}
          businessStatus={ctx.business.status}
          isOwner={ctx.membership.role === "owner"}
        />
      </div>
    </DashboardShell>
  );
}

export default function BusinessSettingsPage({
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
      <BusinessSettingsContent params={params} />
    </Suspense>
  );
}
