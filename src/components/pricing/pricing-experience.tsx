"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Minus,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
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
  billingEnabled?: boolean;
  paymentsEnabled?: boolean;
}

function buildPricingFaqs(options: {
  billingEnabled: boolean;
  paymentsEnabled: boolean;
}) {
  return [
    {
      q: "How does the 14-day Professional free trial work?",
      a: "Every new eligible business owner receives one 14-day Professional evaluation trial upon verification or manual activation—with no card required and no automatic charges afterward. When the trial ends, your workspace safely returns to the free Starter tier.",
    },
    {
      q: "What happens to my appointments and customer records if a plan expires?",
      a: "Your existing appointments, customer history, and service records are always preserved. We never delete bookings or customer information when a trial or cycle ends.",
    },
    {
      q: "Are online payments or automated subscription charges active right now?",
      a: options.billingEnabled || options.paymentsEnabled
        ? "Slotwise workspace subscription billing and customer appointment payments use separate records and policies. Review your dashboard Billing & Payments settings for active gateway availability."
        : "No. Both automated subscription billing and online customer payment collection are currently disabled. Eligible workspaces use Starter free and may submit non-paid manual plan requests in Billing & Plan without entering payment details.",
    },
    {
      q: "What is the difference between requesting a plan and purchasing a subscription?",
      a: options.billingEnabled
        ? "Commercial billing is active in your dashboard Billing & Plan workspace."
        : "While commercial billing is disabled, choosing Professional, Business Plus, or Custom records or prepares a manual plan request for operator review rather than charging a card or activating automated billing. Final paid-tier pricing remains [TO BE CONFIRMED].",
    },
  ];
}

export function PricingExperience({
  plans,
  settings,
  isSignedIn,
  hasBusiness,
  primaryBusinessId,
  configUnavailable = false,
  billingEnabled = false,
  paymentsEnabled = false,
}: PricingExperienceProps) {
  const [interval, setInterval] = useState<SubscriptionBillingInterval>("monthly");
  const faqs = buildPricingFaqs({ billingEnabled, paymentsEnabled });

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
      ? "Register Free Workspace"
      : "Start Free on Starter";

  return (
    <div className="space-y-16 py-12 sm:py-16">
      {/* Hero & Cycle Toggle */}
      <section className="mx-auto max-w-6xl px-4 text-center sm:px-6">
        <Badge
          variant="outline"
          className="h-auto max-w-full whitespace-normal border-primary/25 bg-accent px-3 py-1 text-center text-xs font-medium leading-snug text-accent-foreground"
        >
          {billingEnabled
            ? `Transparent Workspace Plans · ${settings.default_trial_days}-Day Professional Trial`
            : `Pre-Launch Workspace Plans · ${settings.default_trial_days}-Day Professional Trial · Billing Disabled`}
        </Badge>
        <h1 className="mx-auto mt-4 max-w-3xl text-3xl font-semibold tracking-tight text-foreground sm:text-5xl">
          Predictable scheduling plans built to grow with your business.
        </h1>
        <p className="mx-auto mt-4 max-w-2xl text-base leading-relaxed text-muted-foreground">
          {billingEnabled ? (
            <>
              Launch free with Starter, explore full workflow automation during
              your {settings.default_trial_days}-day trial, and upgrade only
              when your team needs multi-staff calendars or deeper analytics.
            </>
          ) : (
            <>
              Launch free with Starter and explore full scheduling features during
              your {settings.default_trial_days}-day evaluation trial. Final
              commercial pricing for paid tiers is{" "}
              <span className="font-mono font-medium text-foreground">
                [TO BE CONFIRMED]
              </span>{" "}
              and automated billing is currently disabled.
            </>
          )}
        </p>

        {!billingEnabled && (
          <div
            role="note"
            aria-label="Provisional pricing disclosure"
            className="mx-auto mt-6 max-w-3xl rounded-xl border border-amber-300 bg-amber-50 p-4 text-left text-xs leading-relaxed text-amber-950"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <p className="font-semibold">
                  PROVISIONAL TIERS — COMMERCIAL BILLING &amp; ONLINE PAYMENTS DISABLED
                </p>
                <p>
                  Final paid-tier pricing has not yet been finalized (
                  <span className="font-mono font-semibold">
                    [TO BE CONFIRMED]
                  </span>
                  ). Paid plan actions below only pre-select or log a{" "}
                  <strong>manual plan request</strong>—never a subscription
                  purchase or card charge. Approved businesses begin on Starter
                  (Free) with one {settings.default_trial_days}-day Professional
                  evaluation trial per owner account.
                </p>
              </div>
            </div>
          </div>
        )}

        {configUnavailable && (
          <div
            role="alert"
            className="mx-auto mt-6 max-w-2xl rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          >
            Live plan configuration is temporarily unavailable. Showing fallback Starter defaults while the configuration issue is resolved.
          </div>
        )}

        <div className="mt-8 flex flex-col items-center gap-2">
          <div className="inline-flex max-w-full flex-wrap items-center justify-center rounded-lg border border-border bg-card p-1 shadow-xs">
            <button
              type="button"
              onClick={() => setInterval("monthly")}
              aria-pressed={interval === "monthly"}
              className={`rounded-md px-4 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
                interval === "monthly"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {billingEnabled ? "Monthly billing" : "Monthly preference"}
            </button>
            <button
              type="button"
              onClick={() => setInterval("annual")}
              aria-pressed={interval === "annual"}
              className={`flex items-center gap-1.5 rounded-md px-4 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
                interval === "annual"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {billingEnabled ? "Annual billing" : "Annual preference"}
              {billingEnabled && (
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                    interval === "annual"
                      ? "bg-primary-foreground/20 text-primary-foreground"
                      : "bg-accent text-accent-foreground"
                  }`}
                >
                  Save 2 months
                </span>
              )}
            </button>
          </div>
          {!billingEnabled && (
            <p className="text-xs text-muted-foreground">
              Select a preferred cycle for manual plan requests. No automated
              checkout or online payment is available.
            </p>
          )}
        </div>
      </section>

      {/* Plan Cards */}
      <section aria-label="Workspace plans" className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
          {plans.map((plan) => {
            const isHighlighted = plan.slug === "professional";
            const isFreePlan =
              plan.monthly_price_subunits === 0 &&
              plan.annual_price_subunits === 0 &&
              !plan.is_custom_starting_at;
            const displayedSubunits =
              interval === "annual"
                ? plan.annual_price_subunits
                : plan.monthly_price_subunits;
            const monthlyEquivalent =
              interval === "annual" && plan.annual_price_subunits > 0
                ? Math.round(plan.annual_price_subunits / 12)
                : plan.monthly_price_subunits;

            const buttonLabel = isFreePlan
              ? primaryCtaLabel
              : billingEnabled
                ? plan.slug === "custom"
                  ? hasBusiness
                    ? "Request Custom in Billing"
                    : "Get Started"
                  : hasBusiness
                    ? `Switch to ${plan.name}`
                    : plan.slug === "professional"
                      ? `Start ${settings.default_trial_days}-Day Trial`
                      : `Select ${plan.name}`
                : plan.slug === "professional"
                  ? hasBusiness
                    ? "Request Professional in Billing"
                    : `Request ${settings.default_trial_days}-Day Trial`
                  : hasBusiness
                    ? `Request ${plan.name} in Billing`
                    : `Request ${plan.name}`;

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
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle className="text-lg font-semibold">
                        {plan.name}
                      </CardTitle>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {!billingEnabled && !isFreePlan && (
                          <Badge
                            variant="outline"
                            className="border-amber-300 bg-amber-50 text-[10px] font-medium text-amber-900"
                          >
                            Provisional · To Be Confirmed
                          </Badge>
                        )}
                        {isHighlighted && (
                          <Badge className="bg-primary text-primary-foreground text-[11px]">
                            Popular
                          </Badge>
                        )}
                      </div>
                    </div>
                    <CardDescription className="min-h-10 text-xs leading-relaxed">
                      {plan.description}
                    </CardDescription>
                    <div className="pt-1">
                      {isFreePlan ? (
                        <>
                          <div className="flex items-baseline gap-1.5">
                            <span className="text-3xl font-semibold tracking-tight text-foreground">
                              Free
                            </span>
                            <span className="text-xs text-muted-foreground">
                              Starter tier
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">
                            Free tier · No card or online payment required
                          </p>
                        </>
                      ) : !billingEnabled ? (
                        <>
                          <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                            Commercial Pricing
                          </p>
                          <div className="mt-0.5 flex items-baseline gap-1.5">
                            <span className="text-2xl font-semibold tracking-tight text-foreground">
                              Pricing To Be Confirmed
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {plan.slug === "professional"
                              ? `Includes ${settings.default_trial_days}-day evaluation trial upon business approval · Final pricing [TO BE CONFIRMED]`
                              : `Preferred cycle: ${interval} · Subject to final confirmation prior to billing launch`}
                          </p>
                        </>
                      ) : (
                        <>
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
                        </>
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

                <CardFooter className="flex flex-col items-stretch gap-2 pt-4">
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
                      {buttonLabel}
                      <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                    </Link>
                  </Button>
                  {!billingEnabled && !isFreePlan && (
                    <p className="text-center text-[11px] leading-snug text-muted-foreground">
                      Manual plan request only — no automated checkout or charge.
                    </p>
                  )}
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
            Every allowance below maps directly to Slotwise&apos;s server-side entitlement model.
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
        <div className="mb-8 flex flex-col gap-3 rounded-xl border border-border bg-card p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                Transparent Billing &amp; Data Protection Disclosure
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                One {settings.default_trial_days}-day evaluation trial per owner
                account. Final paid-tier pricing is{" "}
                <span className="font-mono">[TO BE CONFIRMED]</span> prior to
                commercial launch;{" "}
                {billingEnabled
                  ? "review commercial billing details in your dashboard."
                  : "automated subscription billing and online payment collection remain disabled on this environment, requesting a plan does not charge any account, and appointments are never removed on trial expiration."}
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
          {faqs.map((item) => (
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
