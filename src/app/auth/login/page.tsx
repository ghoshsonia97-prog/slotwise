import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginForm } from "@/components/auth/login-form";
import { sanitizeNextPath } from "@/lib/auth/redirect";
import {
  buildOnboardingNextPath,
  normalizePublicPlanSlug,
  normalizeReferralCodeParam,
} from "@/lib/subscriptions/ui-helpers";

export const metadata: Metadata = {
  title: "Sign in",
};

interface LoginSearchParams {
  next?: string;
  error?: string;
  plan?: string;
  interval?: string;
  trial?: string;
  ref?: string;
}

async function LoginContent({
  searchParams,
}: {
  searchParams: Promise<LoginSearchParams>;
}) {
  const params = await searchParams;
  const hasOnboardingContext = Boolean(
    normalizePublicPlanSlug(params.plan) || normalizeReferralCodeParam(params.ref),
  );
  const derivedNext = hasOnboardingContext
    ? buildOnboardingNextPath({
        plan: params.plan,
        interval: params.interval,
        trial: params.trial,
        ref: params.ref,
      })
    : undefined;
  const nextPath = params.next
    ? sanitizeNextPath(params.next, "/account")
    : derivedNext;

  return <LoginForm nextPath={nextPath} initialError={params.error} />;
}

export default function LoginPage({
  searchParams,
}: {
  searchParams: Promise<LoginSearchParams>;
}) {
  return (
    <Suspense
      fallback={
        <div className="h-80 w-full max-w-md animate-pulse rounded-lg border border-border bg-card" />
      }
    >
      <LoginContent searchParams={searchParams} />
    </Suspense>
  );
}
