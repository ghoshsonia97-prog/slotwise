"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Building2,
  Gift,
  IndianRupee,
  Loader2,
  RefreshCw,
  Settings2,
  ShieldCheck,
  TrendingUp,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { fetchJsonSafe } from "@/lib/http/client-fetch";
import { formatInrSubunits } from "@/lib/subscriptions/formatters";
import { formatSubscriptionDate } from "@/lib/subscriptions/ui-helpers";
import type {
  AdminSaasOverviewMetrics,
  SubscriptionPlanRecord,
} from "@/lib/subscriptions/types";
import type { SubscriptionBillingInterval, SubscriptionStatus } from "@/types/database";

interface AdminSubscriptionItem {
  id: string;
  business_id: string;
  businessName: string;
  businessSlug: string;
  ownerEmail: string;
  planName: string;
  planSlug: string;
  billing_interval: SubscriptionBillingInterval;
  status: SubscriptionStatus;
  trial_ends_at: string | null;
  current_period_end: string | null;
  pendingPlanName?: string | null;
  pendingPlanSlug?: string | null;
  pendingBillingInterval?: SubscriptionBillingInterval | null;
  pendingInvoiceNumber?: string | null;
}

interface AdminReferralItem {
  id: string;
  referral_code: string;
  referrerBusinessName: string;
  referredBusinessName: string;
  status: string;
  created_at: string;
}

interface AdminSaasResponse extends AdminSaasOverviewMetrics {
  plans: SubscriptionPlanRecord[];
  subscriptions: AdminSubscriptionItem[];
  referrals: AdminReferralItem[];
}

export function AdminSaasTab() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  const [data, setData] = useState<AdminSaasResponse | null>(null);
  const [saving, setSaving] = useState(false);

  const isMountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const mutationAbortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  // Settings form state
  const [defaultTrialDays, setDefaultTrialDays] = useState("14");
  const [gracePeriodDays, setGracePeriodDays] = useState("3");
  const [enforcePlanLimits, setEnforcePlanLimits] = useState(false);

  // Plan edit modal
  const [editingPlan, setEditingPlan] = useState<SubscriptionPlanRecord | null>(null);
  const [planMonthlyInr, setPlanMonthlyInr] = useState("0");
  const [planAnnualInr, setPlanAnnualInr] = useState("0");
  const [planDescription, setPlanDescription] = useState("");
  const [planIsPublic, setPlanIsPublic] = useState(true);

  // Subscription override modal
  const [overrideTarget, setOverrideTarget] = useState<AdminSubscriptionItem | null>(
    null,
  );
  const [overridePlanSlug, setOverridePlanSlug] = useState("professional");
  const [overrideStatus, setOverrideStatus] =
    useState<SubscriptionStatus>("active");
  const [overrideInterval, setOverrideInterval] =
    useState<SubscriptionBillingInterval>("monthly");
  const [overrideDays, setOverrideDays] = useState("30");
  const [overrideReason, setOverrideReason] = useState("");

  useEffect(() => {
    Promise.resolve().then(() => setMounted(true));
  }, []);

  const loadSaas = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++requestSeqRef.current;

    setLoading(true);
    setErrorMsg(null);

    const result = await fetchJsonSafe<AdminSaasResponse>("/api/v1/admin/saas", {
      signal: controller.signal,
      fallbackError:
        "Unable to load SaaS analytics right now. Please try again.",
    });

    if (!isMountedRef.current || reqId !== requestSeqRef.current) {
      return;
    }

    if (!result.ok) {
      if (result.aborted) {
        return;
      }
      setErrorMsg(result.message);
      setLoading(false);
      return;
    }

    setData(result.data);
    setDefaultTrialDays(String(result.data.settings.default_trial_days));
    setGracePeriodDays(String(result.data.settings.grace_period_days));
    setEnforcePlanLimits(Boolean(result.data.settings.enforce_plan_limits));
    setErrorMsg(null);
    setLoading(false);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    queueMicrotask(() => {
      if (isMountedRef.current) {
        void loadSaas();
      }
    });
    return () => {
      isMountedRef.current = false;
      abortRef.current?.abort();
      mutationAbortRef.current?.abort();
    };
  }, [loadSaas]);

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;
    setSaving(true);

    const result = await fetchJsonSafe<unknown>("/api/v1/admin/saas", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      fallbackError: "Unable to save settings.",
      body: JSON.stringify({
        kind: "settings",
        defaultTrialDays: Number(defaultTrialDays),
        gracePeriodDays: Number(gracePeriodDays),
        enforcePlanLimits,
      }),
    });

    if (!isMountedRef.current) return;
    setSaving(false);

    if (!result.ok) {
      if (result.aborted) return;
      toast({
        title: "Save failed",
        description: result.message,
        variant: "error",
      });
      return;
    }

    toast({
      title: "Platform billing settings updated",
      variant: "success",
    });
    await loadSaas();
  }

  function openPlanEditor(plan: SubscriptionPlanRecord) {
    setEditingPlan(plan);
    setPlanMonthlyInr(String(plan.monthly_price_subunits / 100));
    setPlanAnnualInr(String(plan.annual_price_subunits / 100));
    setPlanDescription(plan.description);
    setPlanIsPublic(plan.is_public);
  }

  async function handleSavePlan() {
    if (!editingPlan || saving) return;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;
    const planName = editingPlan.name;
    setSaving(true);

    const result = await fetchJsonSafe<unknown>("/api/v1/admin/saas", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      fallbackError: "Unable to update plan.",
      body: JSON.stringify({
        kind: "plan",
        planId: editingPlan.id,
        name: editingPlan.name,
        description: planDescription,
        monthlyPriceSubunits: Math.round(Number(planMonthlyInr) * 100),
        annualPriceSubunits: Math.round(Number(planAnnualInr) * 100),
        isPublic: planIsPublic,
        isActive: editingPlan.is_active,
        isCustomStartingAt: editingPlan.is_custom_starting_at,
        features: editingPlan.features,
        entitlements: editingPlan.entitlements,
      }),
    });

    if (!isMountedRef.current) return;
    setSaving(false);

    if (!result.ok) {
      if (result.aborted) return;
      toast({
        title: "Plan update failed",
        description: result.message,
        variant: "error",
      });
      return;
    }

    toast({
      title: `${planName} updated`,
      variant: "success",
    });
    setEditingPlan(null);
    await loadSaas();
  }

  function openOverrideModal(item: AdminSubscriptionItem) {
    setOverrideTarget(item);
    setOverridePlanSlug(item.pendingPlanSlug ?? item.planSlug);
    setOverrideStatus(
      item.pendingPlanSlug && item.status === "incomplete"
        ? "active"
        : item.status,
    );
    setOverrideInterval(item.pendingBillingInterval ?? item.billing_interval);
    setOverrideDays("30");
    setOverrideReason("");
  }

  async function handleSubmitOverride() {
    if (!overrideTarget || saving) return;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;
    const targetName = overrideTarget.businessName;
    setSaving(true);

    const result = await fetchJsonSafe<unknown>(
      `/api/v1/admin/saas/subscriptions/${overrideTarget.business_id}/override`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        fallbackError: "Unable to override subscription.",
        body: JSON.stringify({
          planSlug: overridePlanSlug,
          billingInterval: overrideInterval,
          status: overrideStatus,
          periodDays: Number(overrideDays),
          reason: overrideReason,
        }),
      },
    );

    if (!isMountedRef.current) return;
    setSaving(false);

    if (!result.ok) {
      if (result.aborted) return;
      toast({
        title: "Override failed",
        description: result.message,
        variant: "error",
      });
      return;
    }

    toast({
      title: "Subscription overridden & audited",
      description: `${targetName} → ${overridePlanSlug} (${overrideStatus})`,
      variant: "success",
    });
    setOverrideTarget(null);
    await loadSaas();
  }

  if (loading && !data) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading SaaS revenue and subscription analytics...
      </div>
    );
  }

  if (!data) {
    return (
      <Card className="border-border bg-card">
        <CardContent className="pt-6">
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                {errorMsg ?? "Unable to load SaaS revenue and subscription analytics."}
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void loadSaas()}
            >
              Retry
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  const s = data.summary;

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void loadSaas()}
          >
            Retry
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-foreground">
            SaaS Subscriptions, Revenue &amp; Plan Controls
          </h2>
          <p className="text-xs text-muted-foreground">
            Calculated strictly from verified subscription records and paid SaaS
            invoices.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void loadSaas()}
          disabled={loading}
        >
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
          Refresh
        </Button>
      </div>

      {/* SaaS Revenue & Lifecycle KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="border-border bg-card">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs">
              <span>MRR / ARR</span>
              <IndianRupee className="h-3.5 w-3.5 text-primary" />
            </CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums">
              {formatInrSubunits(s.mrrSubunits, s.currency)}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0 text-xs text-muted-foreground tabular-nums">
            ARR: {formatInrSubunits(s.arrSubunits, s.currency)} · This month
            collected:{" "}
            {formatInrSubunits(s.monthlySubscriptionRevenueSubunits, s.currency)}
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs">
              <span>Paid vs. Trialing</span>
              <TrendingUp className="h-3.5 w-3.5 text-primary" />
            </CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums text-primary">
              {s.paidSubscribers} paid · {s.trialBusinesses} trial
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0 text-xs text-muted-foreground tabular-nums">
            Conversion: {s.conversionRatePercent}% · Churn: {s.churnRatePercent}%
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs">
              <span>Subscription States</span>
              <Building2 className="h-3.5 w-3.5 text-primary" />
            </CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums">
              {s.activeBusinesses} / {s.totalBusinesses} active
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0 text-xs text-muted-foreground tabular-nums">
            Cancelled: {s.cancelledSubscriptions} · Expired:{" "}
            {s.expiredSubscriptions} · Pending: {s.incompleteSubscriptions}
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between text-xs">
              <span>Referral Funnel</span>
              <Gift className="h-3.5 w-3.5 text-primary" />
            </CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums">
              {data.referralSummary.totalReferredRegistrations} referred
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0 text-xs text-muted-foreground tabular-nums">
            {data.referralSummary.totalReferralCodes} codes ·{" "}
            {data.referralSummary.activatedReferrals} activated ·{" "}
            {data.referralSummary.convertedPaidReferrals} paid
          </CardContent>
        </Card>
      </div>

      {/* Charts: Plan Distribution & Registration Trend */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="text-base font-semibold">
              Plan Distribution
            </CardTitle>
            <CardDescription>
              Businesses assigned to each subscription tier.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!mounted ? (
              <div className="h-52 w-full animate-pulse rounded bg-muted" />
            ) : (
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <BarChart data={data.planDistribution}>
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="var(--border)"
                    />
                    <XAxis
                      dataKey="planName"
                      tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip />
                    <Bar
                      dataKey="count"
                      name="Businesses"
                      fill="var(--chart-1)"
                      radius={[4, 4, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="text-base font-semibold">
              New Business Registrations (6 Months)
            </CardTitle>
            <CardDescription>
              Monthly business onboarding growth.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!mounted ? (
              <div className="h-52 w-full animate-pulse rounded bg-muted" />
            ) : (
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <BarChart data={data.registrationTrends}>
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="var(--border)"
                    />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip />
                    <Bar
                      dataKey="registrations"
                      name="Registrations"
                      fill="var(--chart-3)"
                      radius={[4, 4, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Trial & Enforcement Configuration + Plans */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base font-semibold">
              <Settings2 className="h-4 w-4 text-primary" />
              Trial &amp; Entitlement Controls
            </CardTitle>
            <CardDescription>
              Configure global trial length, grace period, and hard quota
              enforcement.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSaveSettings} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="admin-trial-days">Default Trial Days</Label>
                <Input
                  id="admin-trial-days"
                  type="number"
                  min={1}
                  max={90}
                  value={defaultTrialDays}
                  onChange={(e) => setDefaultTrialDays(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="admin-grace-days">Grace Period Days</Label>
                <Input
                  id="admin-grace-days"
                  type="number"
                  min={0}
                  max={30}
                  value={gracePeriodDays}
                  onChange={(e) => setGracePeriodDays(e.target.value)}
                />
              </div>
              <label className="flex items-start gap-2.5 rounded-md border border-border p-3 text-xs">
                <input
                  type="checkbox"
                  checked={enforcePlanLimits}
                  onChange={(e) => setEnforcePlanLimits(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                />
                <span>
                  <span className="block font-medium text-foreground">
                    Enforce Plan Limits (Hard Quotas)
                  </span>
                  <span className="text-muted-foreground">
                    Keep disabled during staging rollout until verified.
                  </span>
                </span>
              </label>
              <Button
                type="submit"
                size="sm"
                className="w-full"
                disabled={saving || !data.schemaReady}
              >
                Save Billing Settings
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card className="border-border bg-card lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-base font-semibold">
              Configurable Subscription Plans
            </CardTitle>
            <CardDescription>
              Edit pricing dynamically without code deployments.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {data.plans.length === 0 ? (
              <EmptyState
                icon={IndianRupee}
                title="Plans unavailable"
                description="Apply the SaaS subscription migration to configure plans."
              />
            ) : (
              <div className="overflow-x-auto rounded-md border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Plan</TableHead>
                      <TableHead>Monthly</TableHead>
                      <TableHead>Annual</TableHead>
                      <TableHead>Visibility</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.plans.map((p) => (
                      <TableRow key={p.id}>
                        <TableCell className="font-medium text-sm">
                          {p.name}
                        </TableCell>
                        <TableCell className="text-xs tabular-nums">
                          {formatInrSubunits(p.monthly_price_subunits, p.currency)}
                        </TableCell>
                        <TableCell className="text-xs tabular-nums">
                          {formatInrSubunits(p.annual_price_subunits, p.currency)}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-[11px]">
                            {p.is_public ? "Public" : "Hidden"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => openPlanEditor(p)}
                          >
                            Edit Price
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Business Subscriptions Table + Audited Override */}
      <Card className="border-border bg-card">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base font-semibold">
            <ShieldCheck className="h-4 w-4 text-primary" />
            Business Subscriptions &amp; Manual Activations
          </CardTitle>
          <CardDescription>
            Every manual plan override requires an audit reason and records admin
            identity, timestamp, and before/after state.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {data.subscriptions.length === 0 ? (
            <EmptyState
              icon={Building2}
              title="No business subscriptions found"
              description="Registered businesses and their trial/paid states will appear here."
            />
          ) : (
            <div className="overflow-x-auto rounded-md border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Business</TableHead>
                    <TableHead>Owner</TableHead>
                    <TableHead>Plan</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Period / Trial End</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.subscriptions.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className="text-xs font-medium">
                        {item.businessName}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {item.ownerEmail}
                      </TableCell>
                      <TableCell className="text-xs">
                        <div>
                          {item.planName} ({item.billing_interval})
                        </div>
                        {item.pendingPlanName ? (
                          <div className="mt-0.5 text-[11px] text-amber-800">
                            Requested: {item.pendingPlanName} (
                            {item.pendingBillingInterval ??
                              item.billing_interval}
                            )
                            {item.pendingInvoiceNumber
                              ? ` · ${item.pendingInvoiceNumber}`
                              : ""}
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="capitalize text-[11px]">
                          {item.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {item.status === "trialing" && item.trial_ends_at
                          ? formatSubscriptionDate(item.trial_ends_at)
                          : item.current_period_end
                            ? formatSubscriptionDate(item.current_period_end)
                            : "—"}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => openOverrideModal(item)}
                        >
                          Manage / Override
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Plan Pricing Modal */}
      <Dialog
        open={Boolean(editingPlan)}
        onOpenChange={(open) => {
          if (!open) setEditingPlan(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Configure {editingPlan?.name} Plan</DialogTitle>
            <DialogDescription>
              Update monthly and annual pricing (INR) stored in `subscription_plans`.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="edit-plan-monthly">Monthly Price (₹)</Label>
                <Input
                  id="edit-plan-monthly"
                  type="number"
                  min={0}
                  value={planMonthlyInr}
                  onChange={(e) => setPlanMonthlyInr(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-plan-annual">Annual Price (₹)</Label>
                <Input
                  id="edit-plan-annual"
                  type="number"
                  min={0}
                  value={planAnnualInr}
                  onChange={(e) => setPlanAnnualInr(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-plan-desc">Description</Label>
              <Input
                id="edit-plan-desc"
                value={planDescription}
                onChange={(e) => setPlanDescription(e.target.value)}
              />
            </div>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={planIsPublic}
                onChange={(e) => setPlanIsPublic(e.target.checked)}
                className="h-4 w-4 rounded border-input accent-primary"
              />
              Visible on public /pricing page
            </label>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setEditingPlan(null)}
            >
              Cancel
            </Button>
            <Button type="button" onClick={handleSavePlan} disabled={saving}>
              Save Plan
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Audited Subscription Override Modal */}
      <Dialog
        open={Boolean(overrideTarget)}
        onOpenChange={(open) => {
          if (!open) setOverrideTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Override Subscription: {overrideTarget?.businessName}
            </DialogTitle>
            <DialogDescription>
              Audited admin action. Records admin user ID, timestamp, reason, and
              before/after state.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="ovr-plan">Plan</Label>
                <select
                  id="ovr-plan"
                  value={overridePlanSlug}
                  onChange={(e) => setOverridePlanSlug(e.target.value)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                >
                  {data.plans.map((p) => (
                    <option key={p.id} value={p.slug}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ovr-status">Status</Label>
                <select
                  id="ovr-status"
                  value={overrideStatus}
                  onChange={(e) =>
                    setOverrideStatus(e.target.value as SubscriptionStatus)
                  }
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                >
                  {(
                    [
                      "active",
                      "trialing",
                      "past_due",
                      "cancelled",
                      "expired",
                      "incomplete",
                    ] as const
                  ).map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="ovr-interval">Billing Interval</Label>
                <select
                  id="ovr-interval"
                  value={overrideInterval}
                  onChange={(e) =>
                    setOverrideInterval(
                      e.target.value as SubscriptionBillingInterval,
                    )
                  }
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                >
                  <option value="monthly">Monthly</option>
                  <option value="annual">Annual</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ovr-days">Duration (Days)</Label>
                <Input
                  id="ovr-days"
                  type="number"
                  min={1}
                  max={3650}
                  value={overrideDays}
                  onChange={(e) => setOverrideDays(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ovr-reason">Audit Reason (required)</Label>
              <Input
                id="ovr-reason"
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="Manual pilot activation / invoice settlement reference"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOverrideTarget(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={saving || overrideReason.trim().length < 5}
              onClick={handleSubmitOverride}
            >
              Apply Audited Override
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
