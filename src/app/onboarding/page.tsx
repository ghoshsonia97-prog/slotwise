import type { Metadata } from "next";
import { Suspense } from "react";
import { SiteHeader } from "@/components/layout/site-header";
import { OnboardingForm } from "@/components/onboarding/onboarding-form";
import { requireAuthenticatedPage } from "@/lib/auth/guards";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Register Business",
};

async function OnboardingContent() {
  const ctx = await requireAuthenticatedPage("/onboarding");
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
    />
  );
}

export default function OnboardingPage() {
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
          <OnboardingContent />
        </Suspense>
      </main>
    </div>
  );
}
