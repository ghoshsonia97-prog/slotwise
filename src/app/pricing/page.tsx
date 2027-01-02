import type { Metadata } from "next";
import { Suspense } from "react";
import { SiteFooter } from "@/components/layout/site-footer";
import { SiteHeader } from "@/components/layout/site-header";
import { PricingExperience } from "@/components/pricing/pricing-experience";
import { getServerAuthContext } from "@/lib/auth/guards";
import {
  isRazorpayPaymentsEnabled,
  isSubscriptionBillingEnabled,
} from "@/schemas/server-env";
import {
  DEFAULT_BILLING_SETTINGS,
  FALLBACK_STARTER_PLAN,
  isSubscriptionSchemaMissingError,
  mapPlanRow,
} from "@/lib/subscriptions/entitlements";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Pricing & Plans",
  description:
    "Compare Slotwise workspace capabilities, Starter free access, 14-day Professional evaluation trials, and provisional pre-launch tier details.",
};

async function PricingContent() {
  const [authCtx, supabase] = await Promise.all([
    getServerAuthContext(),
    createSupabaseServerClient(),
  ]);

  const [plansRes, settingsRes] = await Promise.all([
    supabase
      .from("subscription_plans")
      .select("*")
      .eq("is_active", true)
      .eq("is_public", true)
      .order("sort_order", { ascending: true }),
    supabase
      .from("platform_billing_settings")
      .select("default_trial_days, grace_period_days, enforce_plan_limits")
      .eq("id", true)
      .maybeSingle(),
  ]);

  const schemaMissing =
    isSubscriptionSchemaMissingError(plansRes.error) ||
    isSubscriptionSchemaMissingError(settingsRes.error);

  const configQueryError =
    !schemaMissing && (plansRes.error || settingsRes.error);
  if (configQueryError) {
    console.error(
      "[pricing] Billing settings/plans query error:",
      plansRes.error?.code ?? settingsRes.error?.code ?? "UNKNOWN",
    );
  }

  const plans =
    !schemaMissing && !configQueryError && plansRes.data && plansRes.data.length > 0
      ? plansRes.data.map(mapPlanRow)
      : [FALLBACK_STARTER_PLAN];

  const settings =
    !schemaMissing && !configQueryError && settingsRes.data
      ? {
          default_trial_days: Number(settingsRes.data.default_trial_days),
          grace_period_days: Number(settingsRes.data.grace_period_days),
          enforce_plan_limits: Boolean(settingsRes.data.enforce_plan_limits),
        }
      : DEFAULT_BILLING_SETTINGS;

  const activeMemberships =
    authCtx?.memberships.filter((m) => m.is_active && m.business !== null) ?? [];
  const hasBusiness = activeMemberships.length > 0;
  const ownerMemberships = activeMemberships.filter((m) => m.role === "owner");
  const primaryBusinessId =
    ownerMemberships.length === 1
      ? ownerMemberships[0].business_id
      : activeMemberships.length === 1
        ? activeMemberships[0].business_id
        : null;

  return (
    <PricingExperience
      plans={plans}
      settings={settings}
      isSignedIn={Boolean(authCtx)}
      hasBusiness={hasBusiness}
      primaryBusinessId={primaryBusinessId}
      configUnavailable={Boolean(configQueryError)}
      billingEnabled={isSubscriptionBillingEnabled()}
      paymentsEnabled={isRazorpayPaymentsEnabled()}
    />
  );
}

export default function PricingPage() {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <SiteHeader />
      <main className="flex-1">
        <Suspense
          fallback={
            <div className="mx-auto max-w-6xl space-y-6 px-4 py-16 sm:px-6">
              <div className="mx-auto h-32 max-w-2xl animate-pulse rounded-xl bg-muted" />
              <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-96 animate-pulse rounded-xl border border-border bg-card"
                  />
                ))}
              </div>
            </div>
          }
        >
          <PricingContent />
        </Suspense>
      </main>
      <SiteFooter />
    </div>
  );
}
