import type { Metadata } from "next";
import { Suspense } from "react";
import { SignupForm } from "@/components/auth/signup-form";
import { sanitizeNextPath } from "@/lib/auth/redirect";
import {
  buildOnboardingNextPath,
  normalizePublicPlanSlug,
  normalizeReferralCodeParam,
} from "@/lib/subscriptions/ui-helpers";

export const metadata: Metadata = {
  title: "Create account",
};

interface SignupSearchParams {
  next?: string;
  plan?: string;
  interval?: string;
  trial?: string;
  ref?: string;
}

async function SignupContent({
  searchParams,
}: {
  searchParams: Promise<SignupSearchParams>;
}) {
  const params = await searchParams;
  const selectedPlan = normalizePublicPlanSlug(params.plan);
  const referralCode = normalizeReferralCodeParam(params.ref);
  const hasOnboardingContext = Boolean(selectedPlan || referralCode);
  const defaultNext = hasOnboardingContext
    ? buildOnboardingNextPath({
        plan: params.plan,
        interval: params.interval,
        trial: params.trial,
        ref: params.ref,
      })
    : "/account";
  const nextPath = sanitizeNextPath(params.next, defaultNext);

  return (
    <SignupForm
      nextPath={nextPath}
      selectedPlan={selectedPlan}
      referralCode={referralCode}
    />
  );
}

export default function SignupPage({
  searchParams,
}: {
  searchParams: Promise<SignupSearchParams>;
}) {
  return (
    <Suspense
      fallback={
        <div className="h-96 w-full max-w-md animate-pulse rounded-lg border border-border bg-card" />
      }
    >
      <SignupContent searchParams={searchParams} />
    </Suspense>
  );
}
