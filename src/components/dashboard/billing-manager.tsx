"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Gift,
  HelpCircle,
  Loader2,
  Receipt,
  RefreshCw,
  RotateCcw,
  Share2,
  Sparkles,
  XCircle,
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { fetchJsonSafe } from "@/lib/http/client-fetch";
import { formatInrSubunits } from "@/lib/subscriptions/formatters";
import {
  buildReferralShareUrl,
  canShowTrialCta,
  formatSubscriptionDate,
  getPlanComparisonNotice,
  getScheduledPlanChangeNotice,
  getSubscriptionInvoiceStatusLabel,
  isInvoiceCancellable,
  type PublicPlanSlug,
  type SupportDestination,
} from "@/lib/subscriptions/ui-helpers";
import type {
  BusinessSubscriptionOverview,
  ReferralConversionSummary,
  SubscriptionInvoiceRecord,
} from "@/lib/subscriptions/types";
import type {
  BusinessStatus,
  SubscriptionBillingInterval,
  SubscriptionInvoiceStatus,
  SubscriptionStatus,
} from "@/types/database";

interface BillingManagerProps {
  businessId: string;
  businessName: string;
  businessStatus?: BusinessStatus;
  businessTimezone?: string | null;
  isOwner: boolean;
  appOrigin?: string;
  serverNowMs?: number;
  supportDestination?: SupportDestination | null;
  initialSelectedPlan?: PublicPlanSlug | null;
  initialInterval?: SubscriptionBillingInterval;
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
    label: "Pending Activation",
    className: "border-amber-200 bg-amber-50 text-amber-800",
  },
};

const INVOICE_STATUS_CLASS: Record<SubscriptionInvoiceStatus, string> = {
  draft: "border-slate-200 bg-slate-100 text-slate-700",
  open: "border-amber-200 bg-amber-50 text-amber-800",
  paid: "border-emerald-200 bg-emerald-50 text-emerald-700",
  void: "border-slate-200 bg-slate-100 text-slate-600",
  uncollectible: "border-red-200 bg-red-50 text-red-700",
};

export function BillingManager({
  businessId,
  businessName,
  businessStatus,
  businessTimezone = "UTC",
  isOwner,
  appOrigin,
  serverNowMs = 0,
  supportDestination = null,
  initialSelectedPlan = null,
  initialInterval,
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
    initialInterval ?? initialOverview.subscription?.billing_interval ?? "monthly",
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [trialBlockedByServer, setTrialBlockedByServer] = useState(false);

  const isMountedRef = useRef(true);
  const refreshAbortRef = useRef<AbortController | null>(null);
  const mutationAbortRef = useRef<AbortController | null>(null);
  const refreshSeqRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      refreshAbortRef.current?.abort();
      mutationAbortRef.current?.abort();
    };
  }, []);

  // Cancellation dialog state
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelError, setCancelError] = useState<string | null>(null);

  // Invoice cancellation feedback state
  const [invoiceFeedback, setInvoiceFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Referral sharing state
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedSupportRef, setCopiedSupportRef] = useState<string | null>(null);
  const subscribeNoop = () => () => {};
  const canNativeShare = useSyncExternalStore(
    subscribeNoop,
    () => typeof navigator !== "undefined" && typeof navigator.share === "function",
    () => false,
  );
  const runtimeOrigin = useSyncExternalStore(
    subscribeNoop,
    () => (typeof window !== "undefined" ? window.location.origin : null),
    () => null,
  );

  const sub = overview.subscription;
  const statusInfo = sub
    ? SUB_STATUS_BADGE[sub.status]
    : SUB_STATUS_BADGE.active;
  const planById = new Map(
    [
      ...overview.allPlans,
      overview.effectivePlan,
      ...(overview.pendingPlan ? [overview.pendingPlan] : []),
    ].map((p) => [p.id, p]),
  );
  const comparablePlans = overview.allPlans.filter(
    (p) => p.is_public && p.is_active,
  );
  const openInvoices = overview.invoices.filter((inv) => inv.status === "open");

  const scheduledChangeNotice = getScheduledPlanChangeNotice({
    subscription: sub,
    pendingPlanName: overview.pendingPlan?.name,
    effectivePlanName: overview.effectivePlan.name,
    timeZone: businessTimezone,
  });

  const trialCtaVisible = canShowTrialCta({
    isOwner,
    schemaReady: overview.schemaReady,
    trialEligibleForOwner: overview.trialEligibleForOwner,
    businessStatus,
    subscription: sub,
    effectivePlanMonthlySubunits: overview.effectivePlan.monthly_price_subunits,
    backendBlocked: trialBlockedByServer,
    nowMs: serverNowMs,
  });

  const resolvedOrigin =
    appOrigin && appOrigin.trim().length > 0 ? appOrigin : runtimeOrigin;
  const referralShareUrl = referral
    ? buildReferralShareUrl(referral.referral_code, resolvedOrigin)
    : null;

  async function refreshOverview() {
    refreshAbortRef.current?.abort();
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    const reqId = ++refreshSeqRef.current;

    const result = await fetchJsonSafe<BusinessSubscriptionOverview>(
      `/api/v1/businesses/${businessId}/subscription`,
      {
        signal: controller.signal,
        fallbackError:
          "Subscription updated, but refreshing billing details failed. Please click Refresh.",
      },
    );

    if (!isMountedRef.current || reqId !== refreshSeqRef.current) {
      return;
    }

    if (!result.ok) {
      if (result.aborted) {
        return;
      }
      setRefreshError(result.message);
      return;
    }

    setOverview(result.data);
    setRefreshError(null);
    router.refresh();
  }

  async function handleStartTrial() {
    if (busyAction !== null) return;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;

    setBusyAction("trial");
    const result = await fetchJsonSafe<unknown>(
      `/api/v1/businesses/${businessId}/subscription/trial`,
      {
        method: "POST",
        signal: controller.signal,
        fallbackError: "Unable to activate free trial.",
      },
    );

    if (!isMountedRef.current) return;
    if (!result.ok) {
      if (result.aborted) {
        setBusyAction(null);
        return;
      }
      if (result.status === 409) {
        setTrialBlockedByServer(true);
      }
      toast({
        title: "Trial unavailable",
        description: result.message,
        variant: "error",
      });
      await refreshOverview();
      if (isMountedRef.current) setBusyAction(null);
      return;
    }

    toast({
      title: "Professional trial started",
      description: `Your ${overview.settings.default_trial_days}-day Professional trial is now active.`,
      variant: "success",
    });
    await refreshOverview();
    if (isMountedRef.current) setBusyAction(null);
  }

  async function handleChangePlan(planSlug: string) {
    if (busyAction !== null) return;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;

    setBusyAction(`plan:${planSlug}`);
    setInvoiceFeedback(null);

    const result = await fetchJsonSafe<{
      outcome?: string;
      invoiceNumber?: string | null;
    }>(`/api/v1/businesses/${businessId}/subscription/change-plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      fallbackError: "Unable to update subscription.",
      body: JSON.stringify({ planSlug, billingInterval: interval }),
    });

    if (!isMountedRef.current) return;
    if (!result.ok) {
      if (!result.aborted) {
        toast({
          title: "Plan update failed",
          description: result.message,
          variant: "error",
        });
      }
      setBusyAction(null);
      return;
    }

    const outcome = result.data?.outcome;
    toast({
      title:
        outcome === "activated_free"
          ? "Switched to Starter"
          : outcome === "downgrade_scheduled"
            ? "Downgrade scheduled"
            : "Upgrade request recorded",
      description:
        outcome === "pending_payment_verification"
          ? `Pending request ${result.data?.invoiceNumber ?? ""} recorded. Your plan stays ${overview.effectivePlan.name} until activation completes.`
          : "Your subscription details have been updated.",
      variant: "success",
    });
    await refreshOverview();
    if (isMountedRef.current) setBusyAction(null);
  }

  async function handleConfirmCancel() {
    if (busyAction !== null) return;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;

    setBusyAction("cancel");
    setCancelError(null);

    const result = await fetchJsonSafe<{ cancelAtPeriodEnd?: boolean }>(
      `/api/v1/businesses/${businessId}/subscription/cancel`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        fallbackError: "Unable to cancel subscription right now.",
        body: JSON.stringify({
          immediate: false,
          reason: cancelReason.trim() ? cancelReason.trim() : undefined,
        }),
      },
    );

    if (!isMountedRef.current) return;
    if (!result.ok) {
      if (!result.aborted) {
        setCancelError(result.message);
        toast({
          title: "Cancellation failed",
          description: result.message,
          variant: "error",
        });
      }
      setBusyAction(null);
      return;
    }

    setCancelDialogOpen(false);
    setCancelReason("");
    toast({
      title: "Subscription cancelled",
      description: result.data?.cancelAtPeriodEnd
        ? "Your plan will remain active until the end of your current billing period."
        : "Existing appointments and customer records remain completely intact.",
      variant: "success",
    });
    await refreshOverview();
    if (isMountedRef.current) setBusyAction(null);
  }

  async function handleCancelPendingInvoice(inv: SubscriptionInvoiceRecord) {
    if (busyAction !== null || !isInvoiceCancellable(inv)) return;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;

    setBusyAction(`cancel-invoice:${inv.id}`);
    setInvoiceFeedback(null);

    const result = await fetchJsonSafe<unknown>(
      `/api/v1/businesses/${businessId}/subscription/invoices/${inv.id}/cancel`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        fallbackError:
          "Unable to cancel this pending request. Please contact support with your invoice reference.",
        body: JSON.stringify({}),
      },
    );

    if (!isMountedRef.current) return;
    if (!result.ok) {
      if (result.aborted) {
        setBusyAction(null);
        return;
      }
      setInvoiceFeedback({ type: "error", message: result.message });
      toast({
        title: "Cannot cancel request",
        description: result.message,
        variant: "error",
      });
      await refreshOverview();
      if (isMountedRef.current) setBusyAction(null);
      return;
    }

    const successMsg = `Pending request ${inv.invoice_number} has been cancelled.`;
    setInvoiceFeedback({ type: "success", message: successMsg });
    toast({
      title: "Request cancelled",
      description: successMsg,
      variant: "success",
    });
    await refreshOverview();
    if (isMountedRef.current) setBusyAction(null);
  }

  async function handleReactivate() {
    if (busyAction !== null) return;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;

    setBusyAction("reactivate");
    const result = await fetchJsonSafe<unknown>(
      `/api/v1/businesses/${businessId}/subscription/reactivate`,
      {
        method: "POST",
        signal: controller.signal,
        fallbackError: "Subscription could not be reactivated.",
      },
    );

    if (!isMountedRef.current) return;
    if (!result.ok) {
      if (!result.aborted) {
        toast({
          title: "Reactivation failed",
          description: result.message,
          variant: "error",
        });
      }
      setBusyAction(null);
      return;
    }

    toast({
      title: "Subscription reactivated",
      description: "Your subscription status is active again.",
      variant: "success",
    });
    await refreshOverview();
    if (isMountedRef.current) setBusyAction(null);
  }

  async function handleGenerateReferral() {
    if (busyAction !== null) return;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;

    setBusyAction("referral");
    const result = await fetchJsonSafe<{
      referral?: { referralCode: string; isActive: boolean };
    }>(`/api/v1/businesses/${businessId}/referrals`, {
      method: "POST",
      signal: controller.signal,
      fallbackError: "Unable to generate referral code.",
    });

    if (!isMountedRef.current) return;
    if (!result.ok) {
      if (!result.aborted) {
        toast({
          title: "Referral unavailable",
          description: result.message,
          variant: "error",
        });
      }
      setBusyAction(null);
      return;
    }

    if (!result.data?.referral) {
      toast({
        title: "Referral unavailable",
        description: "Unable to generate referral code.",
        variant: "error",
      });
      setBusyAction(null);
      return;
    }

    setReferral({
      referral_code: result.data.referral.referralCode,
      is_active: result.data.referral.isActive,
      created_at: new Date().toISOString(),
    });
    toast({
      title: "Referral code ready",
      description: `Share ${result.data.referral.referralCode} with fellow businesses.`,
      variant: "success",
    });
    setBusyAction(null);
  }

  async function handleCopyText(
    value: string,
    mode: "code" | "link" | "support",
    fallbackTitle: string,
  ) {
    try {
      await navigator.clipboard.writeText(value);
      if (mode === "code") {
        setCopiedCode(true);
        setTimeout(() => setCopiedCode(false), 2000);
      } else if (mode === "link") {
        setCopiedLink(true);
        setTimeout(() => setCopiedLink(false), 2000);
      } else {
        setCopiedSupportRef(value);
        setTimeout(() => setCopiedSupportRef(null), 2000);
      }
      toast({
        title: fallbackTitle,
        description: value,
        variant: "success",
      });
    } catch {
      toast({
        title: fallbackTitle,
        description: value,
        variant: "success",
      });
    }
  }

  async function handleNativeShare(shareUrl: string, code: string) {
    if (typeof navigator === "undefined" || typeof navigator.share !== "function") {
      return;
    }
    try {
      await navigator.share({
        title: `Join Slotwise with ${businessName}'s referral`,
        text: `Register your business on Slotwise using referral code ${code}.`,
        url: shareUrl,
      });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return;
      }
      await handleCopyText(shareUrl, "link", "Referral link ready to paste");
    }
  }

  const canCancel =
    isOwner &&
    sub &&
    !sub.cancel_at_period_end &&
    (sub.status === "trialing" ||
      (sub.status === "active" && overview.effectivePlan.slug !== "starter") ||
      sub.status === "incomplete");

  const canReactivate =
    isOwner &&
    sub &&
    (sub.status === "cancelled" || sub.status === "expired");

  const hasFuturePaidPeriod =
    sub?.status === "active" &&
    Boolean(sub.current_period_end) &&
    new Date(sub.current_period_end!).getTime() > serverNowMs;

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
          pending upgrade requests, and business referral link.
        </p>
      </div>

      {refreshError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <span>{refreshError}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void refreshOverview()}
          >
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>
      )}

      {!overview.schemaReady && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Subscription database migration has not been applied to this database
            yet. Showing default Starter plan safely.
          </span>
        </div>
      )}

      {scheduledChangeNotice && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <CalendarClock className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-medium">{scheduledChangeNotice}</p>
            <p className="mt-0.5 text-xs text-amber-800">
              All existing appointments, services, and customer records remain
              intact when the plan transition completes.
            </p>
          </div>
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
              {sub && (
                <Badge
                  variant="outline"
                  className="capitalize text-[11px] text-muted-foreground"
                >
                  {sub.billing_interval}
                </Badge>
              )}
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
                ? `${overview.trialDaysRemaining} day(s) remaining in your Professional trial (ends ${formatSubscriptionDate(sub.trial_ends_at, businessTimezone)}).`
                : openInvoices.length > 0 && overview.pendingPlan && !sub?.cancel_at_period_end
                  ? overview.billingEnabled
                    ? `Request for ${overview.pendingPlan.name} is pending payment verification. Your workspace remains on ${overview.effectivePlan.name} until completed.`
                    : `Request for ${overview.pendingPlan.name} is pending manual activation. Your workspace remains on ${overview.effectivePlan.name} until completed.`
                  : sub?.status === "expired"
                    ? "Your previous cycle expired. Existing appointments and customer records remain preserved on Starter."
                    : overview.effectivePlan.description}
            </CardDescription>
          </div>

          <div className="flex flex-wrap gap-2">
            {trialCtaVisible && (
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
                {busyAction === "reactivate" ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                )}
                Reactivate
              </Button>
            )}
            {canCancel && overview.schemaReady && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setCancelError(null);
                  setCancelDialogOpen(true);
                }}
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
                ? formatSubscriptionDate(sub.trial_ends_at, businessTimezone)
                : formatSubscriptionDate(sub?.current_period_end ?? null, businessTimezone)}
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

      {/* Pending Upgrade Requests */}
      {openInvoices.length > 0 && (
        <Card className="border-amber-200 bg-card">
          <CardHeader className="border-b border-border/70 pb-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-1">
                <CardTitle className="flex items-center gap-2 text-base font-semibold">
                  <Receipt className="h-4 w-4 text-amber-700" />
                  Pending Upgrade Requests ({openInvoices.length})
                </CardTitle>
                <CardDescription>
                  These are unfulfilled subscription requests—not active plans or
                  paid receipts. Your plan will not switch until payment or
                  manual activation settles.
                </CardDescription>
              </div>
              <Badge
                variant="outline"
                className="border-amber-200 bg-amber-50 text-amber-800"
              >
                {overview.billingEnabled
                  ? "Awaiting Payment Verification"
                  : "Manual Activation Required"}
              </Badge>
            </div>
          </CardHeader>

          <CardContent className="space-y-3 pt-4">
            {invoiceFeedback && (
              <div
                role={invoiceFeedback.type === "error" ? "alert" : "status"}
                className={`rounded-md border px-3 py-2 text-xs ${
                  invoiceFeedback.type === "error"
                    ? "border-destructive/30 bg-destructive/10 text-destructive"
                    : "border-emerald-200 bg-emerald-50 text-emerald-800"
                }`}
              >
                {invoiceFeedback.message}
              </div>
            )}

            {openInvoices.map((inv) => {
              const requestedPlan = planById.get(inv.plan_id);
              const isCancelling = busyAction === `cancel-invoice:${inv.id}`;
              const refText = `Invoice ${inv.invoice_number} | Business ${businessId} | Plan ${requestedPlan?.name ?? "Paid Plan"} (${inv.billing_interval})`;

              return (
                <div
                  key={inv.id}
                  className="flex flex-col gap-4 rounded-lg border border-border bg-muted/20 p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-foreground">
                        {inv.invoice_number}
                      </span>
                      <Badge
                        variant="outline"
                        className={INVOICE_STATUS_CLASS[inv.status]}
                      >
                        {overview.billingEnabled
                          ? "Pending Payment"
                          : "Pending Activation (Not Paid)"}
                      </Badge>
                    </div>
                    <p className="text-sm font-medium text-foreground">
                      Requested plan:{" "}
                      {requestedPlan?.name ?? "Subscription Plan"} (
                      {inv.billing_interval}) ·{" "}
                      <span className="tabular-nums">
                        {formatInrSubunits(inv.amount_subunits, inv.currency)}
                      </span>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Requested on {formatSubscriptionDate(inv.issued_at, businessTimezone)}
                      {inv.period_start && inv.period_end
                        ? ` · Period ${formatSubscriptionDate(inv.period_start, businessTimezone)} – ${formatSubscriptionDate(inv.period_end, businessTimezone)}`
                        : " · Period starts after verified activation"}
                    </p>
                    {!overview.billingEnabled && (
                      <p className="flex items-start gap-1.5 pt-1 text-xs text-muted-foreground">
                        <HelpCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                        <span>
                          Online subscription checkout is currently disabled. No
                          charge has been collected; share this request reference
                          with Slotwise support for manual review or cancel it
                          below.
                        </span>
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {supportDestination ? (
                      <Button variant="outline" size="sm" asChild>
                        <a
                          href={
                            supportDestination.kind === "email"
                              ? `${supportDestination.href}?subject=${encodeURIComponent(
                                  `Slotwise Subscription Request ${inv.invoice_number}`,
                                )}`
                              : supportDestination.href
                          }
                          target={
                            supportDestination.kind === "url"
                              ? "_blank"
                              : undefined
                          }
                          rel={
                            supportDestination.kind === "url"
                              ? "noopener noreferrer"
                              : undefined
                          }
                        >
                          {supportDestination.label}
                        </a>
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          handleCopyText(
                            refText,
                            "support",
                            "Support reference copied",
                          )
                        }
                      >
                        {copiedSupportRef === refText ? (
                          <CheckCircle2 className="mr-1.5 h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="mr-1.5 h-3.5 w-3.5" />
                        )}
                        Copy Request Reference
                      </Button>
                    )}

                    {isOwner && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busyAction !== null}
                        onClick={() => handleCancelPendingInvoice(inv)}
                      >
                        {isCancelling ? (
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <XCircle className="mr-1.5 h-3.5 w-3.5" />
                        )}
                        Cancel Request
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {/* Plan Comparison & Upgrade/Downgrade */}
      <div className="space-y-4">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div>
            <h3 className="text-lg font-semibold text-foreground">
              Compare &amp; Switch Plans
            </h3>
            <p className="text-xs text-muted-foreground">
              {getPlanComparisonNotice(overview.billingEnabled)}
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
          {comparablePlans.map((plan) => {
            const isCurrent = overview.effectivePlan.slug === plan.slug;
            const isHighlightedFromPricing = initialSelectedPlan === plan.slug;
            const subunits =
              interval === "annual"
                ? plan.annual_price_subunits
                : plan.monthly_price_subunits;
            const isBusy = busyAction === `plan:${plan.slug}`;

            return (
              <Card
                key={plan.id}
                className={`flex flex-col justify-between border bg-card ${
                  isCurrent
                    ? "border-primary ring-1 ring-primary/20"
                    : isHighlightedFromPricing
                      ? "border-primary/60 ring-1 ring-primary/15"
                      : "border-border"
                }`}
              >
                <div>
                  <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle className="text-base font-semibold">
                        {plan.name}
                      </CardTitle>
                      <div className="flex items-center gap-1.5">
                        {isHighlightedFromPricing && !isCurrent && (
                          <Badge
                            variant="outline"
                            className="border-primary/25 bg-accent/60 text-accent-foreground text-[10px]"
                          >
                            Selected
                          </Badge>
                        )}
                        {isCurrent && (
                          <Badge
                            variant="outline"
                            className="border-primary/30 bg-accent text-accent-foreground text-[10px]"
                          >
                            Current
                          </Badge>
                        )}
                      </div>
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

                <CardFooter className="flex flex-col items-stretch gap-1.5 pt-3">
                  {isOwner ? (
                    <>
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
                      {!overview.billingEnabled &&
                        subunits > 0 &&
                        !(isCurrent && sub?.status === "active") && (
                          <p className="text-center text-[11px] text-muted-foreground">
                            Logs a manual support request — no payment collected.
                          </p>
                        )}
                    </>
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
                      <TableHead>Dates</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {overview.invoices.map((inv) => {
                      const plan = planById.get(inv.plan_id);
                      const statusClass = INVOICE_STATUS_CLASS[inv.status];
                      const statusLabel = getSubscriptionInvoiceStatusLabel(
                        inv.status,
                        overview.billingEnabled,
                      );
                      const cancellable = isOwner && isInvoiceCancellable(inv);
                      const isCancelling =
                        busyAction === `cancel-invoice:${inv.id}`;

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
                            <Badge
                              variant="outline"
                              className={statusClass}
                            >
                              {statusLabel}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            <div>Issued {formatSubscriptionDate(inv.issued_at, businessTimezone)}</div>
                            {inv.paid_at && (
                              <div>Paid {formatSubscriptionDate(inv.paid_at, businessTimezone)}</div>
                            )}
                          </TableCell>
                          <TableCell className="text-right">
                            {cancellable ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={busyAction !== null}
                                onClick={() => handleCancelPendingInvoice(inv)}
                              >
                                {isCancelling ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  "Cancel Request"
                                )}
                              </Button>
                            ) : (
                              <span className="text-[11px] text-muted-foreground">
                                —
                              </span>
                            )}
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
              Business Referral Program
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
                  <div>
                    <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                      Referral Code
                    </p>
                    <span className="font-mono text-sm font-semibold tracking-wider text-foreground">
                      {referral.referral_code}
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-label="Copy referral code"
                    onClick={() =>
                      handleCopyText(
                        referral.referral_code,
                        "code",
                        "Referral code copied",
                      )
                    }
                  >
                    {copiedCode ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </Button>
                </div>

                {referralShareUrl && (
                  <div className="space-y-2 rounded-lg border border-border bg-muted/25 p-3">
                    <p className="text-[11px] font-medium text-foreground">
                      Shareable Signup Link
                    </p>
                    <p className="truncate font-mono text-[11px] text-muted-foreground">
                      {referralShareUrl}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="flex-1"
                        onClick={() =>
                          handleCopyText(
                            referralShareUrl,
                            "link",
                            "Referral link copied",
                          )
                        }
                      >
                        {copiedLink ? (
                          <CheckCircle2 className="mr-1.5 h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="mr-1.5 h-3.5 w-3.5" />
                        )}
                        {copiedLink ? "Link Copied" : "Copy Link"}
                      </Button>
                      {canNativeShare && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            handleNativeShare(
                              referralShareUrl,
                              referral.referral_code,
                            )
                          }
                        >
                          <Share2 className="mr-1.5 h-3.5 w-3.5" />
                          Share
                        </Button>
                      )}
                    </div>
                  </div>
                )}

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
                  Generate a unique referral code and shareable link for your
                  business. Self-referrals are blocked automatically, and no
                  automatic payouts are issued.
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

      {/* Cancellation Confirmation Dialog */}
      <Dialog
        open={cancelDialogOpen}
        onOpenChange={(open) => {
          if (busyAction === "cancel") return;
          setCancelDialogOpen(open);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Confirm subscription cancellation</DialogTitle>
            <DialogDescription>
              Review how cancelling affects{" "}
              <span className="font-medium text-foreground">{businessName}</span>{" "}
              before confirming.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 text-xs">
            <div className="space-y-1.5 rounded-lg border border-border bg-muted/30 p-3">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Current plan</span>
                <span className="font-semibold text-foreground">
                  {overview.effectivePlan.name} ({statusInfo.label})
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">
                  {sub?.status === "trialing"
                    ? "Trial end date"
                    : "Current period end"}
                </span>
                <span className="font-medium text-foreground">
                  {sub?.status === "trialing"
                    ? formatSubscriptionDate(sub.trial_ends_at, businessTimezone)
                    : formatSubscriptionDate(sub?.current_period_end, businessTimezone)}
                </span>
              </div>
            </div>

            <div className="space-y-1.5 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
              <p className="font-medium">What happens next</p>
              <p>
                {hasFuturePaidPeriod
                  ? `Access to ${overview.effectivePlan.name} features continues until ${formatSubscriptionDate(sub?.current_period_end, businessTimezone)}, after which your business automatically switches to the free Starter plan.`
                  : sub?.status === "trialing"
                    ? "Cancelling ends your Professional free trial immediately and returns your business to the free Starter plan."
                    : "Pending plan requests are cleared and your business switches to the free Starter plan."}
              </p>
              <p>
                All existing appointments, services, and customer histories remain
                completely preserved.
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="cancel-sub-reason" className="text-xs">
                Reason for cancelling{" "}
                <span className="font-normal text-muted-foreground">
                  (Optional)
                </span>
              </Label>
              <Textarea
                id="cancel-sub-reason"
                rows={2}
                maxLength={300}
                placeholder="Let us know why you are cancelling..."
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                disabled={busyAction === "cancel"}
              />
            </div>

            {cancelError && (
              <div
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              >
                {cancelError}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busyAction === "cancel"}
              onClick={() => setCancelDialogOpen(false)}
            >
              Keep Plan
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={busyAction !== null}
              onClick={handleConfirmCancel}
            >
              {busyAction === "cancel" && (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              )}
              Confirm Cancellation
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
