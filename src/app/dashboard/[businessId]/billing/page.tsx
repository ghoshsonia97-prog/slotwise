import type { Metadata } from "next";
import { Suspense } from "react";
import { BillingManager } from "@/components/dashboard/billing-manager";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { requireBusinessAccessPage } from "@/lib/auth/guards";
import {
  isSubscriptionSchemaMissingError,
  loadBusinessSubscriptionOverview,
} from "@/lib/subscriptions/entitlements";
import {
  normalizeBillingInterval,
  normalizePublicPlanSlug,
  resolveSupportDestination,
} from "@/lib/subscriptions/ui-helpers";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getPublicEnv, getPublicSupportConfig } from "@/schemas/env";

export const metadata: Metadata = {
  title: "Billing & Subscription",
};

async function BusinessBillingContent({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ plan?: string; interval?: string }>;
}) {
  const [{ businessId }, queryParams] = await Promise.all([params, searchParams]);
  const selectedPlanSlug = normalizePublicPlanSlug(queryParams.plan);
  const selectedInterval = queryParams.interval
    ? normalizeBillingInterval(queryParams.interval)
    : undefined;
  const ctx = await requireBusinessAccessPage(
    businessId,
    `/dashboard/${businessId}/billing`,
    { requireOwner: true },
  );

  const admin = createSupabaseAdminClient();
  const [overview, refRes, convRes] = await Promise.all([
    loadBusinessSubscriptionOverview(
      admin,
      ctx.business.id,
      ctx.business.owner_id,
      ctx.business.timezone,
    ),
    admin
      .from("business_referrals")
      .select("referral_code, is_active, created_at")
      .eq("business_id", ctx.business.id)
      .maybeSingle(),
    admin
      .from("referral_conversions")
      .select(
        "id, referral_code, status, activated_at, converted_at, created_at",
      )
      .eq("referrer_business_id", ctx.business.id)
      .order("created_at", { ascending: false })
      .limit(50),
  ]);

  const refSchemaMissing =
    isSubscriptionSchemaMissingError(refRes.error) ||
    isSubscriptionSchemaMissingError(convRes.error);

  const publicEnv = getPublicEnv();
  const supportDestination = resolveSupportDestination(getPublicSupportConfig());
  const snapshotIso = new Date().toISOString();
  const serverNowMs = Date.parse(snapshotIso);

  return (
    <DashboardShell
      business={ctx.business}
      membership={ctx.membership}
      memberships={ctx.memberships}
    >
      <BillingManager
        businessId={ctx.business.id}
        businessName={ctx.business.name}
        businessStatus={ctx.business.status}
        businessTimezone={ctx.business.timezone}
        isOwner={true}
        appOrigin={publicEnv.NEXT_PUBLIC_APP_URL}
        serverNowMs={serverNowMs}
        supportDestination={supportDestination}
        initialSelectedPlan={selectedPlanSlug}
        initialInterval={selectedInterval}
        initialOverview={overview}
        initialReferral={refSchemaMissing ? null : (refRes.data ?? null)}
        initialConversions={refSchemaMissing ? [] : (convRes.data ?? [])}
      />
    </DashboardShell>
  );
}

export default function BusinessBillingPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ plan?: string; interval?: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-background p-6">
          <div className="mx-auto max-w-6xl space-y-4">
            <div className="h-24 w-full animate-pulse rounded-xl border border-border bg-card" />
            <div className="h-96 w-full animate-pulse rounded-xl border border-border bg-card" />
          </div>
        </div>
      }
    >
      <BusinessBillingContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}
