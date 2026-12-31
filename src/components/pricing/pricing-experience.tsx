"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, CheckCircle2, Minus, ShieldCheck, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatInrSubunits } from "@/lib/subscriptions/formatters";
import { buildPricingPlanHref } from "@/lib/subscriptions/ui-helpers";
import type {
  PlatformBillingSettingsRecord,
  SubscriptionPlanRecord,
} from "@/lib/subscriptions/types";
import type { SubscriptionBillingInterval } from "@/types/database";

interface PricingExperienceProps {
  plans: SubscriptionPlanRecord[];
  settings: PlatformBillingSettingsRecord;
  isSignedIn: boolean;
  hasBusiness: boolean;
  primaryBusinessId?: string | null;
  configUnavailable?: boolean;
}

const FAQS = [
  {
    q: "How does the 14-day Professional free trial work?",
    a: "Every new eligible business owner receives one 14-day Professional trial upon verification or manual activation—no fake charges or automatic cancellation of your booking data afterward. When the trial ends, your account safely falls back to the Starter plan.",
  },
  {
    q: "What happens to my appointments and customer records if a plan expires?",
    a: "Your existing appointments, customer history, and service records are always preserved. We never delete bookings or customer information when a trial or paid cycle ends.",
  },
  {
    q: "How are Slotwise subscription fees separated from customer appointment payments?",
    a: "Slotwise SaaS subscriptions (paid by businesses to Slotwise) use separate invoices and payment records from customer appointment payments (collected directly into a business's connected merchant account).",
  },
  {
    q: "Can I switch between Starter and higher tiers or cancel anytime?",
    a: "Yes. You can compare plans, request upgrades, switch back to Starter, or reactivate eligible subscriptions directly from your Business Dashboard → Billing & Plan page.",
  },
];

export function PricingExperience({
  plans,
  settings,
  isSignedIn,
  hasBusiness,
  primaryBusinessId,
  configUnavailable = false,
}: PricingExperienceProps) {
  const [interval, setInterval] = useState<SubscriptionBillingInterval>("monthly");

  const primaryCtaHref = hasBusiness
    ? primaryBusinessId
      ? `/dashboard/${encodeURIComponent(primaryBusinessId)}/billing`
      : "/dashboard"
    : isSignedIn
      ? "/onboarding"
      : "/auth/signup";
  const primaryCtaLabel = hasBusiness
    ? "Manage Plan in Dashboard"
    : isSignedIn
      ? "Register Business"
      : "Start Free on Starter";

  return (
    <div className="space-y-16 py-12 sm:py-16">
      {/* Hero & Billing Toggle */}
      <section className="mx-auto max-w-6xl px-4 text-center sm:px-6">
        <Badge
          variant="outline"
          className="border-primary/25 bg-accent px-3 py-1 text-xs font-medium text-accent-foreground"
        >
          Simple, Transparent SaaS Pricing · {settings.default_trial_days}-Day Professional Trial
        </Badge>
        <h1 className="mx-auto mt-4 max-w-3xl text-3xl font-semibold tracking-tight text-foreground sm:text-5xl">
          Predictable scheduling plans built to grow with your business.
        </h1>
        <p className="mx-auto mt-4 max-w-2xl text-base leading-relaxed text-muted-foreground">
          Launch free with Starter, explore full workflow automation during your{" "}
          {settings.default_trial_days}-day trial, and upgrade only when your team
          needs multi-staff calendars or deeper revenue analytics.
        </p>

        {configUnavailable && (
          <div
            role="alert"
            className="mx-auto mt-6 max-w-2xl rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          >
            Live plan configuration is temporarily unavailable. Showing fallback Starter defaults while the configuration issue is resolved.
          </div>
        )}

        <div className="mt-8 inline-flex items-center rounded-lg border border-border bg-card p-1 shadow-xs">
          <button
            type="button"
            onClick={() => setInterval("monthly")}
            className={`rounded-md px-4 py-1.5 text-sm font-medium transition-colors ${
              interval === "monthly"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Monthly billing
          </button>
          <button
            type="button"
            onClick={() => setInterval("annual")}
            className={`flex items-center gap-1.5 rounded-md px-4 py-1.5 text-sm font-medium transition-colors ${
              interval === "annual"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Annual billing
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                interval === "annual"
                  ? "bg-primary-foreground/20 text-primary-foreground"
                  : "bg-accent text-accent-foreground"
              }`}
            >
              Save 2 months
            </span>
          </button>
        </div>
      </section>

      {/* Plan Cards */}
      <section aria-label="Subscription plans" className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
          {plans.map((plan) => {
            const isHighlighted = plan.slug === "professional";
            const displayedSubunits =
              interval === "annual"
                ? plan.annual_price_subunits
                : plan.monthly_price_subunits;
            const monthlyEquivalent =
              interval === "annual" && plan.annual_price_subunits > 0
                ? Math.round(plan.annual_price_subunits / 12)
                : plan.monthly_price_subunits;

            return (
              <Card
                key={plan.id}
                className={`flex flex-col justify-between border bg-card ${
                  isHighlighted
                    ? "border-primary ring-1 ring-primary/25 shadow-sm"
                    : "border-border shadow-xs"
                }`}
              >
                <div>
                  <CardHeader className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="text-lg font-semibold">
                        {plan.name}
                      </CardTitle>
                      {isHighlighted && (
                        <Badge className="bg-primary text-primary-foreground text-[11px]">
                          Popular
                        </Badge>
                      )}
                    </div>
                    <CardDescription className="min-h-10 text-xs leading-relaxed">
                      {plan.description}
                    </CardDescription>
                    <div className="pt-1">
                      {plan.is_custom_starting_at && (
                        <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                          Starting at
                        </p>
                      )}
                      <div className="flex items-baseline gap-1">
                        <span className="text-3xl font-semibold tracking-tight text-foreground tabular-nums">
                          {formatInrSubunits(displayedSubunits, plan.currency)}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          /{interval === "annual" ? "year" : "month"}
                        </span>
                      </div>
                      {interval === "annual" && displayedSubunits > 0 && (
                        <p className="mt-1 text-xs text-primary">
                          Equivalent to{" "}
                          {formatInrSubunits(monthlyEquivalent, plan.currency)}/mo billed annually
                        </p>
                      )}
                      {displayedSubunits === 0 && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Free forever · No credit card required
                        </p>
                      )}
                    </div>
                  </CardHeader>

                  <CardContent className="space-y-2.5 border-t border-border/70 pt-4 text-xs text-muted-foreground">
                    {plan.features.map((feat) => (
                      <p key={feat} className="flex items-start gap-2">
                        <Check
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary"
                          aria-hidden="true"
                        />
                        <span>{feat}</span>
                      </p>
                    ))}
                  </CardContent>
                </div>

                <CardFooter className="pt-4">
                  <Button
                    asChild
                    variant={isHighlighted ? "default" : "outline"}
                    className="w-full"
                  >
                    <Link
                      href={buildPricingPlanHref({
                        planSlug: plan.slug,
                        interval,
                        isSignedIn,
                        hasBusiness,
                        primaryBusinessId,
                      })}
                    >
                      {plan.slug === "starter"
                        ? primaryCtaLabel
                        : plan.slug === "custom"
                          ? hasBusiness
                            ? "Request Custom in Billing"
                            : "Get Started"
                          : hasBusiness
                            ? `Switch to ${plan.name}`
                            : plan.slug === "professional"
                              ? `Start ${settings.default_trial_days}-Day Trial`
                              : `Select ${plan.name}`}
                      <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                    </Link>
                  </Button>
                </CardFooter>
              </Card>
            );
          })}
        </div>
      </section>

      {/* Feature Comparison Matrix */}
      <section className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mb-6">
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">
            Compare plan capabilities
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Every allowance below maps directly to Slotwise’s server-side entitlement model.
          </p>
        </div>

        <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-xs">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/40">
                <th className="px-4 py-3 font-semibold text-foreground">Capability</th>
                {plans.map((p) => (
                  <th key={p.id} className="px-4 py-3 font-semibold text-foreground">
                    {p.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70 text-xs">
              <tr>
                <td className="px-4 py-3 font-medium text-foreground">
                  Monthly appointments
                </td>
                {plans.map((p) => (
                  <td key={p.id} className="px-4 py-3 text-muted-foreground tabular-nums">
                    {p.entitlements.max_monthly_appointments === null
                      ? "Unlimited (fair-use)"
                      : `Up to ${p.entitlements.max_monthly_appointments}/mo`}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="px-4 py-3 font-medium text-foreground">
                  Active staff calendars
                </td>
                {plans.map((p) => (
                  <td key={p.id} className="px-4 py-3 text-muted-foreground tabular-nums">
                    {p.entitlements.max_staff_members === null
                      ? "Unlimited / custom"
                      : `Up to ${p.entitlements.max_staff_members}`}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="px-4 py-3 font-medium text-foreground">Analytics tier</td>
                {plans.map((p) => (
                  <td key={p.id} className="px-4 py-3 capitalize text-muted-foreground">
                    {p.entitlements.analytics_tier}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="px-4 py-3 font-medium text-foreground">
                  Custom storefront colors &amp; tagline
                </td>
                {plans.map((p) => (
                  <td key={p.id} className="px-4 py-3">
                    {p.entitlements.custom_branding ? (
                      <CheckCircle2 className="h-4 w-4 text-primary" aria-label="Included" />
                    ) : (
                      <Minus className="h-4 w-4 text-muted-foreground" aria-label="Not included" />
                    )}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="px-4 py-3 font-medium text-foreground">
                  Automated appointment reminders
                </td>
                {plans.map((p) => (
                  <td key={p.id} className="px-4 py-3">
                    {p.entitlements.automated_reminders ? (
                      <CheckCircle2 className="h-4 w-4 text-primary" aria-label="Included" />
                    ) : (
                      <Minus className="h-4 w-4 text-muted-foreground" aria-label="Not included" />
                    )}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="px-4 py-3 font-medium text-foreground">Priority support</td>
                {plans.map((p) => (
                  <td key={p.id} className="px-4 py-3">
                    {p.entitlements.priority_support ? (
                      <CheckCircle2 className="h-4 w-4 text-primary" aria-label="Included" />
                    ) : (
                      <Minus className="h-4 w-4 text-muted-foreground" aria-label="Not included" />
                    )}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* Transparent Billing Terms & FAQ */}
      <section className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mb-8 flex flex-col gap-2 rounded-xl border border-border bg-card p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                Transparent Billing &amp; Data Protection Guarantee
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                One {settings.default_trial_days}-day trial per owner account.
                Provisional staging tier pricing is{" "}
                <span className="font-mono">[TO BE CONFIRMED]</span> prior to
                commercial launch; online subscription checkout remains disabled
                in staging and appointments are never removed on expiration.
              </p>
            </div>
          </div>
          <Button variant="outline" size="sm" asChild className="shrink-0">
            <Link href={primaryCtaHref}>
              <Sparkles className="mr-1.5 h-3.5 w-3.5" />
              {primaryCtaLabel}
            </Link>
          </Button>
        </div>

        <h2 className="text-2xl font-semibold tracking-tight text-foreground">
          Frequently asked questions
        </h2>
        <div className="mt-6 grid gap-4 md:grid-cols-2">
          {FAQS.map((item) => (
            <Card key={item.q} className="border-border bg-card">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold">{item.q}</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {item.a}
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>
    </div>
  );
}
