import type { Metadata } from "next";
import { Suspense } from "react";
import { BillingManager } from "@/components/dashboard/billing-manager";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { requireBusinessAccessPage } from "@/lib/auth/guards";
import {
  isSubscriptionSchemaMissingError,
  loadBusinessSubscriptionOverview,
} from "@/lib/subscriptions/entitlements";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const metadata: Metadata = {
  title: "Billing & Subscription",
};

async function BusinessBillingContent({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const ctx = await requireBusinessAccessPage(
    businessId,
    `/dashboard/${businessId}/billing`,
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

  return (
    <DashboardShell
      business={ctx.business}
      membership={ctx.membership}
      memberships={ctx.memberships}
    >
      <BillingManager
        businessId={ctx.business.id}
        businessName={ctx.business.name}
        isOwner={ctx.membership.role === "owner"}
        initialOverview={overview}
        initialReferral={refSchemaMissing ? null : (refRes.data ?? null)}
        initialConversions={refSchemaMissing ? [] : (convRes.data ?? [])}
      />
    </DashboardShell>
  );
}

export default function BusinessBillingPage({
  params,
}: {
  params: Promise<{ businessId: string }>;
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
      <BusinessBillingContent params={params} />
    </Suspense>
  );
}
