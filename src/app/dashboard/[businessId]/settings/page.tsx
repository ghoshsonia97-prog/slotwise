import type { Metadata } from "next";
import { Suspense } from "react";
import { BusinessSettingsForm } from "@/components/dashboard/business-settings-form";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { RazorpayPaymentsPanel } from "@/components/dashboard/razorpay-payments-panel";
import { requireBusinessAccessPage } from "@/lib/auth/guards";
import { loadBusinessSubscriptionOverview } from "@/lib/subscriptions/entitlements";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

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
  const isOwner = ctx.membership.role === "owner";

  const [{ data: categories }, overview] = await Promise.all([
    ctx.supabase
      .from("categories")
      .select("id, name, slug")
      .eq("is_active", true)
      .order("sort_order", { ascending: true }),
    isOwner
      ? loadBusinessSubscriptionOverview(
          createSupabaseAdminClient(),
          ctx.business.id,
          ctx.business.owner_id,
          ctx.business.timezone,
        )
      : Promise.resolve(null),
  ]);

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
          isOwner={isOwner}
          brandingGate={
            overview
              ? {
                  hasEntitlement: overview.entitlements.custom_branding,
                  enforcePlanLimits:
                    overview.schemaReady && overview.settings.enforce_plan_limits,
                  currentPlanName: overview.effectivePlan.name,
                  requiredPlanName: "Professional",
                  upgradeHref: `/dashboard/${ctx.business.id}/billing?plan=professional`,
                }
              : {
                  hasEntitlement: false,
                  enforcePlanLimits: false,
                  currentPlanName: "Owner managed",
                  requiredPlanName: "Professional",
                  upgradeHref: `/dashboard/${ctx.business.id}`,
                }
          }
        />
        {isOwner && (
          <RazorpayPaymentsPanel
            businessId={ctx.business.id}
            businessStatus={ctx.business.status}
            isOwner={true}
          />
        )}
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
