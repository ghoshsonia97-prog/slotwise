"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Gift,
  Loader2,
  Receipt,
  RotateCcw,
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
import { EmptyState } from "@/components/ui/empty-state";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { formatInrSubunits } from "@/lib/subscriptions/entitlements";
import type {
  BusinessSubscriptionOverview,
  ReferralConversionSummary,
} from "@/lib/subscriptions/types";
import type { SubscriptionBillingInterval, SubscriptionStatus } from "@/types/database";

interface BillingManagerProps {
  businessId: string;
  businessName: string;
  isOwner: boolean;
  initialOverview: BusinessSubscriptionOverview;
  initialReferral: {
    referral_code: string;
    is_active: boolean;
    created_at: string;
  } | null;
  initialConversions: Array<
    Pick<
      ReferralConversionSummary,
      "id" | "referral_code" | "status" | "activated_at" | "converted_at" | "created_at"
    >
  >;
}

const SUB_STATUS_BADGE: Record<
  SubscriptionStatus,
  { label: string; className: string }
> = {
  trialing: {
    label: "Free Trial",
    className: "border-primary/30 bg-accent text-accent-foreground",
  },
  active: {
    label: "Active",
    className: "border-emerald-200 bg-emerald-50 text-emerald-700",
  },
  past_due: {
    label: "Past Due (Grace)",
    className: "border-amber-200 bg-amber-50 text-amber-800",
  },
  cancelled: {
    label: "Cancelled",
    className: "border-slate-200 bg-slate-100 text-slate-700",
  },
  expired: {
    label: "Expired",
    className: "border-red-200 bg-red-50 text-red-700",
  },
  incomplete: {
    label: "Pending Payment",
    className: "border-amber-200 bg-amber-50 text-amber-800",
  },
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("en-IN", {
      dateStyle: "medium",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function BillingManager({
  businessId,
  businessName,
  isOwner,
  initialOverview,
  initialReferral,
  initialConversions,
}: BillingManagerProps) {
  const router = useRouter();
  const { toast } = useToast();
  const [overview, setOverview] = useState(initialOverview);
  const [referral, setReferral] = useState(initialReferral);
  const [conversions] = useState(initialConversions);
  const [interval, setInterval] = useState<SubscriptionBillingInterval>(
    initialOverview.subscription?.billing_interval ?? "monthly",
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  const sub = overview.subscription;
  const statusInfo = sub
    ? SUB_STATUS_BADGE[sub.status]
    : SUB_STATUS_BADGE.active;
  const planById = new Map(overview.allPlans.map((p) => [p.id, p]));

  async function refreshOverview() {
    const res = await fetch(`/api/v1/businesses/${businessId}/subscription`, {
      cache: "no-store",
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.data) {
      setOverview(json.data);
    }
    router.refresh();
  }

  async function handleStartTrial() {
    setBusyAction("trial");
    try {
      const res = await fetch(
        `/api/v1/businesses/${businessId}/subscription/trial`,
        { method: "POST" },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast({
          title: "Trial unavailable",
          description: json?.error?.message ?? "Unable to activate free trial.",
          variant: "error",
        });
        return;
      }
      toast({
        title: "Professional trial started",
        description: `Your ${overview.settings.default_trial_days}-day Professional trial is now active.`,
        variant: "success",
      });
      await refreshOverview();
    } finally {
      setBusyAction(null);
    }
  }

  async function handleChangePlan(planSlug: string) {
    setBusyAction(`plan:${planSlug}`);
    try {
      const res = await fetch(
        `/api/v1/businesses/${businessId}/subscription/change-plan`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ planSlug, billingInterval: interval }),
        },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast({
          title: "Plan update failed",
          description: json?.error?.message ?? "Unable to update subscription.",
          variant: "error",
        });
        return;
      }
      const outcome = json?.data?.outcome;
      toast({
        title:
          outcome === "activated_free"
            ? "Switched to Starter"
            : outcome === "downgrade_scheduled"
              ? "Downgrade scheduled"
              : "Upgrade invoice created",
        description:
          outcome === "pending_payment_verification"
            ? `Invoice ${json?.data?.invoiceNumber ?? ""} created as open/incomplete pending verified subscription payment.`
            : "Your subscription details have been updated.",
        variant: "success",
      });
      await refreshOverview();
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCancel() {
    setBusyAction("cancel");
    try {
      const res = await fetch(
        `/api/v1/businesses/${businessId}/subscription/cancel`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ immediate: false }),
        },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast({
          title: "Cancellation failed",
          description: json?.error?.message ?? "Unable to cancel subscription.",
          variant: "error",
        });
        return;
      }
      toast({
        title: "Subscription cancelled",
        description:
          "Existing appointments and customer records remain completely intact.",
        variant: "success",
      });
      await refreshOverview();
    } finally {
      setBusyAction(null);
    }
  }

  async function handleReactivate() {
    setBusyAction("reactivate");
    try {
      const res = await fetch(
        `/api/v1/businesses/${businessId}/subscription/reactivate`,
        { method: "POST" },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast({
          title: "Reactivation failed",
          description:
            json?.error?.message ?? "Subscription could not be reactivated.",
          variant: "error",
        });
        return;
      }
      toast({
        title: "Subscription reactivated",
        description: "Your subscription status is active again.",
        variant: "success",
      });
      await refreshOverview();
    } finally {
      setBusyAction(null);
    }
  }

  async function handleGenerateReferral() {
    setBusyAction("referral");
    try {
      const res = await fetch(`/api/v1/businesses/${businessId}/referrals`, {
        method: "POST",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.data?.referral) {
        toast({
          title: "Referral unavailable",
          description:
            json?.error?.message ?? "Unable to generate referral code.",
          variant: "error",
        });
        return;
      }
      setReferral({
        referral_code: json.data.referral.referralCode,
        is_active: json.data.referral.isActive,
        created_at: new Date().toISOString(),
      });
      toast({
        title: "Referral code ready",
        description: `Share ${json.data.referral.referralCode} with fellow businesses.`,
        variant: "success",
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCopyReferral(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      toast({
        title: "Copy code",
        description: `Referral code: ${code}`,
        variant: "success",
      });
    }
  }

  const canCancel =
    isOwner &&
    sub &&
    (sub.status === "trialing" ||
      (sub.status === "active" && overview.effectivePlan.slug !== "starter") ||
      sub.status === "incomplete");

  const canReactivate =
    isOwner &&
    sub &&
    (sub.status === "cancelled" || sub.status === "expired");

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-primary">
          Subscription &amp; Billing
        </p>
        <h2 className="mt-0.5 text-2xl font-semibold tracking-tight text-foreground">
          {businessName} Plan &amp; Entitlements
        </h2>
        <p className="text-sm text-muted-foreground">
          Manage your Slotwise SaaS subscription, trial timeline, plan allowances,
          invoices, and business referral code.
        </p>
      </div>

      {!overview.schemaReady && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Subscription database migration has not been applied to this database
            yet. Showing default Starter plan safely.
          </span>
        </div>
      )}

      {/* Current Subscription Card */}
      <Card className="border-border bg-card">
        <CardHeader className="flex flex-col gap-3 border-b border-border/70 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-lg font-semibold">
                Current Plan: {overview.effectivePlan.name}
              </CardTitle>
              <Badge variant="outline" className={statusInfo.className}>
                {statusInfo.label}
              </Badge>
              {!overview.settings.enforce_plan_limits && (
                <Badge
                  variant="outline"
                  className="border-border bg-muted text-muted-foreground text-[11px]"
                >
                  Soft Usage Tracking
                </Badge>
              )}
            </div>
            <CardDescription className="mt-1">
              {sub?.status === "trialing" && overview.trialDaysRemaining !== null
                ? `${overview.trialDaysRemaining} day(s) remaining in your Professional trial (ends ${formatDate(sub.trial_ends_at)}).`
                : sub?.status === "incomplete" && overview.pendingPlan
                  ? `Upgrade to ${overview.pendingPlan.name} is pending verified payment settlement.`
                  : sub?.status === "expired"
                    ? "Your previous cycle expired. Existing appointments and customer records remain preserved on Starter."
                    : overview.effectivePlan.description}
            </CardDescription>
          </div>

          <div className="flex flex-wrap gap-2">
            {isOwner &&
              overview.schemaReady &&
              overview.trialEligibleForOwner &&
              sub?.status !== "trialing" && (
                <Button
                  type="button"
                  size="sm"
                  onClick={handleStartTrial}
                  disabled={busyAction !== null}
                >
                  {busyAction === "trial" ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Start {overview.settings.default_trial_days}-Day Pro Trial
                </Button>
              )}
            {canReactivate && overview.schemaReady && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleReactivate}
                disabled={busyAction !== null}
              >
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                Reactivate
              </Button>
            )}
            {canCancel && overview.schemaReady && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleCancel}
                disabled={busyAction !== null}
              >
                Cancel Plan
              </Button>
            )}
          </div>
        </CardHeader>

        <CardContent className="grid gap-4 pt-5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-border bg-muted/30 p-3.5">
            <p className="text-xs text-muted-foreground">Monthly Bookings Used</p>
            <p className="mt-1 text-xl font-semibold text-foreground tabular-nums">
              {overview.usage.monthlyAppointments}
              <span className="text-xs font-normal text-muted-foreground">
                {" "}
                /{" "}
                {overview.entitlements.max_monthly_appointments ?? "Unlimited"}
              </span>
            </p>
          </div>
          <div className="rounded-lg border border-border bg-muted/30 p-3.5">
            <p className="text-xs text-muted-foreground">Active Staff Calendars</p>
            <p className="mt-1 text-xl font-semibold text-foreground tabular-nums">
              {overview.usage.activeStaffCount}
              <span className="text-xs font-normal text-muted-foreground">
                {" "}
                / {overview.entitlements.max_staff_members ?? "Unlimited"}
              </span>
            </p>
          </div>
          <div className="rounded-lg border border-border bg-muted/30 p-3.5">
            <p className="text-xs text-muted-foreground">Renewal / Trial End</p>
            <p className="mt-1 text-sm font-semibold text-foreground">
              {sub?.status === "trialing"
                ? formatDate(sub.trial_ends_at)
                : formatDate(sub?.current_period_end ?? null)}
            </p>
          </div>
          <div className="rounded-lg border border-border bg-muted/30 p-3.5">
            <p className="text-xs text-muted-foreground">SaaS Billing Gateway</p>
            <p className="mt-1 text-sm font-semibold text-foreground">
              {overview.billingEnabled
                ? "Online Checkout Active"
                : "Staged (Pending Gateway)"}
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Plan Comparison & Upgrade/Downgrade */}
      <div className="space-y-4">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div>
            <h3 className="text-lg font-semibold text-foreground">
              Compare &amp; Switch Plans
            </h3>
            <p className="text-xs text-muted-foreground">
              Paid upgrades generate an open invoice in `incomplete` status until
              verified payment settles.
            </p>
          </div>

          <div className="inline-flex items-center rounded-lg border border-border bg-card p-1">
            <button
              type="button"
              onClick={() => setInterval("monthly")}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                interval === "monthly"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setInterval("annual")}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                interval === "annual"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Annual
            </button>
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {overview.allPlans.map((plan) => {
            const isCurrent = overview.effectivePlan.slug === plan.slug;
            const subunits =
              interval === "annual"
                ? plan.annual_price_subunits
                : plan.monthly_price_subunits;
            const isBusy = busyAction === `plan:${plan.slug}`;

            return (
              <Card
                key={plan.id}
                className={`flex flex-col justify-between border bg-card ${
                  isCurrent ? "border-primary ring-1 ring-primary/20" : "border-border"
                }`}
              >
                <div>
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="text-base font-semibold">
                        {plan.name}
                      </CardTitle>
                      {isCurrent && (
                        <Badge
                          variant="outline"
                          className="border-primary/30 bg-accent text-accent-foreground text-[10px]"
                        >
                          Current
                        </Badge>
                      )}
                    </div>
                    <div className="pt-1">
                      <span className="text-2xl font-semibold tabular-nums text-foreground">
                        {formatInrSubunits(subunits, plan.currency)}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        /{interval === "annual" ? "yr" : "mo"}
                      </span>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-1.5 text-xs text-muted-foreground">
                    {plan.features.slice(0, 5).map((f) => (
                      <p key={f} className="flex items-start gap-1.5">
                        <Check className="mt-0.5 h-3 w-3 shrink-0 text-primary" />
                        <span>{f}</span>
                      </p>
                    ))}
                  </CardContent>
                </div>

                <CardFooter className="pt-3">
                  {isOwner ? (
                    <Button
                      type="button"
                      size="sm"
                      variant={isCurrent ? "outline" : "default"}
                      className="w-full"
                      disabled={
                        !overview.schemaReady ||
                        busyAction !== null ||
                        (isCurrent && sub?.status === "active")
                      }
                      onClick={() => handleChangePlan(plan.slug)}
                    >
                      {isBusy ? (
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CreditCard className="mr-1.5 h-3.5 w-3.5" />
                      )}
                      {isCurrent && sub?.status === "active"
                        ? "Active Plan"
                        : subunits === 0
                          ? "Switch to Starter"
                          : `Request ${plan.name}`}
                    </Button>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">
                      Owner privileges required to change plan.
                    </p>
                  )}
                </CardFooter>
              </Card>
            );
          })}
        </div>
      </div>

      {/* Billing History & Referral Grid */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="border-border bg-card lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg font-semibold">
              <Receipt className="h-4 w-4 text-primary" />
              SaaS Subscription Invoices
            </CardTitle>
            <CardDescription>
              Slotwise platform subscription invoices only (separate from customer
              appointment payments).
            </CardDescription>
          </CardHeader>
          <CardContent>
            {overview.invoices.length === 0 ? (
              <EmptyState
                icon={Receipt}
                title="No subscription invoices yet"
                description="Invoices and payment receipts for Slotwise plan subscriptions will appear here."
              />
            ) : (
              <div className="overflow-x-auto rounded-md border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Invoice</TableHead>
                      <TableHead>Plan</TableHead>
                      <TableHead>Amount</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Issued</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {overview.invoices.map((inv) => {
                      const plan = planById.get(inv.plan_id);
                      return (
                        <TableRow key={inv.id}>
                          <TableCell className="font-mono text-xs">
                            {inv.invoice_number}
                          </TableCell>
                          <TableCell className="text-xs">
                            {plan?.name ?? "Plan"} ({inv.billing_interval})
                          </TableCell>
                          <TableCell className="text-xs font-medium tabular-nums">
                            {formatInrSubunits(inv.amount_subunits, inv.currency)}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="capitalize text-[11px]">
                              {inv.status}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {formatDate(inv.issued_at)}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg font-semibold">
              <Gift className="h-4 w-4 text-primary" />
              Business Referral Code
            </CardTitle>
            <CardDescription>
              Invite fellow service businesses to Slotwise and track verified
              activations and conversions.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {referral ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2.5">
                  <span className="font-mono text-sm font-semibold tracking-wider text-foreground">
                    {referral.referral_code}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => handleCopyReferral(referral.referral_code)}
                  >
                    {copiedCode ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </Button>
                </div>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-md border border-border p-2">
                    <p className="text-base font-semibold tabular-nums">
                      {conversions.length}
                    </p>
                    <p className="text-[11px] text-muted-foreground">Referred</p>
                  </div>
                  <div className="rounded-md border border-border p-2">
                    <p className="text-base font-semibold tabular-nums">
                      {
                        conversions.filter(
                          (c) =>
                            c.status === "activated" ||
                            c.status === "converted_paid",
                        ).length
                      }
                    </p>
                    <p className="text-[11px] text-muted-foreground">Active</p>
                  </div>
                  <div className="rounded-md border border-border p-2">
                    <p className="text-base font-semibold tabular-nums">
                      {
                        conversions.filter((c) => c.status === "converted_paid")
                          .length
                      }
                    </p>
                    <p className="text-[11px] text-muted-foreground">Paid</p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  Generate a unique referral code for your business. Rewards are
                  subject to approved program terms; no automatic payouts are
                  issued.
                </p>
                {isOwner && overview.schemaReady && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="w-full"
                    disabled={busyAction !== null}
                    onClick={handleGenerateReferral}
                  >
                    {busyAction === "referral" && (
                      <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    )}
                    Generate Referral Code
                  </Button>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
