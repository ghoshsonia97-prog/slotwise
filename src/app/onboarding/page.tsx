import type { Metadata } from "next";
import { Suspense } from "react";
import { SiteHeader } from "@/components/layout/site-header";
import { OnboardingForm } from "@/components/onboarding/onboarding-form";
import { requireAuthenticatedPage } from "@/lib/auth/guards";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  buildOnboardingNextPath,
  normalizeBillingInterval,
  normalizePublicPlanSlug,
  normalizeReferralCodeParam,
} from "@/lib/subscriptions/ui-helpers";

export const metadata: Metadata = {
  title: "Register Business",
};

interface OnboardingSearchParams {
  ref?: string;
  plan?: string;
  interval?: string;
  trial?: string;
}

async function OnboardingContent({
  searchParams,
}: {
  searchParams: Promise<OnboardingSearchParams>;
}) {
  const params = await searchParams;
  const defaultReferralCode = normalizeReferralCodeParam(params.ref);
  const selectedPlan = normalizePublicPlanSlug(params.plan);
  const selectedInterval = normalizeBillingInterval(params.interval);
  const onboardingNextPath = buildOnboardingNextPath(params);

  const ctx = await requireAuthenticatedPage(onboardingNextPath);
  const supabase = await createSupabaseServerClient();

  const { data: categories } = await supabase
    .from("categories")
    .select("id, name, slug")
    .eq("is_active", true)
    .order("sort_order", { ascending: true });

  return (
    <OnboardingForm
      categories={categories ?? []}
      defaultEmail={ctx.user.email ?? ""}
      defaultTimezone={ctx.profile?.preferred_timezone ?? "UTC"}
      isEmailVerified={ctx.isEmailVerified}
      defaultReferralCode={defaultReferralCode}
      selectedPlan={selectedPlan}
      selectedInterval={selectedInterval}
    />
  );
}

export default function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<OnboardingSearchParams>;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <SiteHeader />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8 sm:px-6">
        <div className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Business Onboarding
          </h1>
          <p className="text-sm text-muted-foreground">
            Create your organization workspace on Slotwise.
          </p>
        </div>

        <Suspense
          fallback={
            <div className="h-96 w-full animate-pulse rounded-lg border border-border bg-card" />
          }
        >
          <OnboardingContent searchParams={searchParams} />
        </Suspense>
      </main>
    </div>
  );
}
