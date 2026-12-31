import { sanitizeNextPath } from "@/lib/auth/redirect";
import type {
  BusinessSubscriptionRecord,
  SubscriptionInvoiceRecord,
} from "@/lib/subscriptions/types";
import type {
  SubscriptionBillingInterval,
  SubscriptionInvoiceStatus,
} from "@/types/database";

export const PUBLIC_PLAN_SLUGS = [
  "starter",
  "professional",
  "business_plus",
  "custom",
] as const;

export type PublicPlanSlug = (typeof PUBLIC_PLAN_SLUGS)[number];

const PUBLIC_PLAN_SLUG_SET = new Set<string>(PUBLIC_PLAN_SLUGS);

export interface SupportDestination {
  href: string;
  label: string;
  kind: "email" | "url";
}

export function normalizePublicPlanSlug(
  value: string | null | undefined,
): PublicPlanSlug | null {
  if (!value) return null;
  const trimmed = value.trim().toLowerCase();
  return PUBLIC_PLAN_SLUG_SET.has(trimmed) ? (trimmed as PublicPlanSlug) : null;
}

export function normalizeBillingInterval(
  value: string | null | undefined,
): SubscriptionBillingInterval {
  return value?.trim().toLowerCase() === "annual" ? "annual" : "monthly";
}

export function normalizeReferralCodeParam(
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  const normalized = value.trim().toUpperCase();
  return /^[A-Z0-9]{6,20}$/.test(normalized) ? normalized : null;
}

export function buildOnboardingNextPath(params: {
  plan?: string | null;
  interval?: string | null;
  trial?: string | null;
  ref?: string | null;
}): string {
  const query = new URLSearchParams();
  const validPlan = normalizePublicPlanSlug(params.plan);
  if (validPlan) {
    query.set("plan", validPlan);
    if (validPlan !== "starter") {
      query.set("interval", normalizeBillingInterval(params.interval));
    }
    if (validPlan === "professional" && params.trial === "1") {
      query.set("trial", "1");
    }
  }
  const validRef = normalizeReferralCodeParam(params.ref);
  if (validRef) {
    query.set("ref", validRef);
  }
  const qs = query.toString();
  return sanitizeNextPath(qs ? `/onboarding?${qs}` : "/onboarding", "/onboarding");
}

export function buildPricingPlanHref(params: {
  planSlug: string;
  interval?: SubscriptionBillingInterval;
  isSignedIn: boolean;
  hasBusiness: boolean;
  primaryBusinessId?: string | null;
}): string {
  const validPlan = normalizePublicPlanSlug(params.planSlug);
  const safeInterval = normalizeBillingInterval(params.interval);

  if (!validPlan) {
    return params.hasBusiness ? "/dashboard" : params.isSignedIn ? "/onboarding" : "/auth/signup";
  }

  const query = new URLSearchParams();
  query.set("plan", validPlan);
  if (validPlan !== "starter") {
    query.set("interval", safeInterval);
  }

  if (params.hasBusiness) {
    if (params.primaryBusinessId) {
      return `/dashboard/${encodeURIComponent(params.primaryBusinessId)}/billing?${query.toString()}`;
    }
    query.set("select", "1");
    return `/dashboard?${query.toString()}`;
  }

  if (validPlan === "professional") {
    query.set("trial", "1");
  }

  if (params.isSignedIn) {
    return `/onboarding?${query.toString()}`;
  }

  return `/auth/signup?${query.toString()}`;
}

export function buildReferralShareUrl(
  referralCode: string,
  appOrigin: string | null | undefined,
): string | null {
  const validCode = normalizeReferralCodeParam(referralCode);
  if (!validCode || !appOrigin) return null;

  try {
    const parsed = new URL(appOrigin.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return `${parsed.origin}/auth/signup?ref=${encodeURIComponent(validCode)}`;
  } catch {
    return null;
  }
}

export function resolveSupportDestination(config: {
  supportEmail?: string | null;
  supportUrl?: string | null;
}): SupportDestination | null {
  const url = config.supportUrl?.trim();
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return {
          href: parsed.toString(),
          label: "Contact Billing Support",
          kind: "url",
        };
      }
    } catch {
      // Ignore invalid optional URL config cleanly
    }
  }

  const email = config.supportEmail?.trim();
  if (email && /^[^\s@<>?&#]+@[^\s@<>?&#]+\.[^\s@<>?&#]+$/.test(email)) {
    return {
      href: `mailto:${email}`,
      label: `Email ${email}`,
      kind: "email",
    };
  }

  return null;
}

export function normalizeIanaTimeZone(timeZone?: string | null): string {
  const trimmed = typeof timeZone === "string" ? timeZone.trim() : "";
  if (!trimmed) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return trimmed;
  } catch {
    return "UTC";
  }
}

export function formatSubscriptionDate(
  iso: string | null | undefined,
  timeZone?: string | null,
): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("en-IN", {
      dateStyle: "medium",
      timeZone: normalizeIanaTimeZone(timeZone),
    }).format(date);
  } catch {
    return iso;
  }
}

export function isInvoiceCancellable(
  invoice: Pick<SubscriptionInvoiceRecord, "status" | "paid_at">,
): boolean {
  return invoice.status === "open" && invoice.paid_at === null;
}

export function hasActivePaidSubscriptionPeriod(params: {
  subscription: Pick<
    BusinessSubscriptionRecord,
    "status" | "cancel_at_period_end" | "current_period_end"
  > | null;
  effectivePlanMonthlySubunits: number;
  nowMs?: number;
}): boolean {
  const { subscription, effectivePlanMonthlySubunits, nowMs = Date.now() } = params;
  if (!subscription || effectivePlanMonthlySubunits <= 0) {
    return false;
  }
  if (subscription.status === "active") {
    return true;
  }
  if (
    subscription.status === "cancelled" &&
    subscription.cancel_at_period_end &&
    subscription.current_period_end
  ) {
    const endMs = new Date(subscription.current_period_end).getTime();
    return Number.isFinite(endMs) && endMs > nowMs;
  }
  return false;
}

export function canShowTrialCta(params: {
  isOwner: boolean;
  schemaReady: boolean;
  trialEligibleForOwner: boolean;
  businessStatus?: string | null;
  subscription: Pick<
    BusinessSubscriptionRecord,
    "status" | "cancel_at_period_end" | "current_period_end"
  > | null;
  effectivePlanMonthlySubunits: number;
  backendBlocked?: boolean;
  nowMs?: number;
}): boolean {
  if (
    !params.isOwner ||
    !params.schemaReady ||
    !params.trialEligibleForOwner ||
    params.backendBlocked
  ) {
    return false;
  }
  if (
    params.businessStatus === "suspended" ||
    params.businessStatus === "archived"
  ) {
    return false;
  }
  if (
    params.subscription?.status === "trialing" ||
    params.subscription?.status === "past_due"
  ) {
    return false;
  }
  if (
    hasActivePaidSubscriptionPeriod({
      subscription: params.subscription,
      effectivePlanMonthlySubunits: params.effectivePlanMonthlySubunits,
      nowMs: params.nowMs,
    })
  ) {
    return false;
  }
  return true;
}

export function getScheduledPlanChangeNotice(params: {
  subscription: Pick<
    BusinessSubscriptionRecord,
    "cancel_at_period_end" | "current_period_end" | "status"
  > | null;
  pendingPlanName: string | null | undefined;
  effectivePlanName: string;
  timeZone?: string | null;
}): string | null {
  const { subscription, pendingPlanName, effectivePlanName, timeZone } = params;
  if (!subscription || !subscription.cancel_at_period_end) {
    return null;
  }

  const effectiveDate = subscription.current_period_end
    ? formatSubscriptionDate(subscription.current_period_end, timeZone)
    : null;

  if (pendingPlanName) {
    return effectiveDate
      ? `Your plan is scheduled to change to ${pendingPlanName} on ${effectiveDate}.`
      : `Your plan is scheduled to change to ${pendingPlanName} at the end of your current billing period.`;
  }

  if (effectiveDate) {
    return `Your ${effectivePlanName} plan is scheduled to cancel on ${effectiveDate}. You retain access until then, after which your workspace returns to Starter.`;
  }

  return `Your ${effectivePlanName} plan is scheduled to cancel at the end of your current billing period.`;
}

export function getSubscriptionInvoiceStatusLabel(
  status: SubscriptionInvoiceStatus,
  billingEnabled: boolean,
): string {
  switch (status) {
    case "open":
      return billingEnabled ? "Pending Payment" : "Pending Activation";
    case "draft":
      return "Draft";
    case "paid":
      return "Paid";
    case "void":
      return "Cancelled";
    case "uncollectible":
      return "Uncollectible";
  }
}

export function getPlanComparisonNotice(billingEnabled: boolean): string {
  return billingEnabled
    ? "Paid upgrades create a pending invoice request until verified payment or authorized activation completes."
    : "Online checkout is currently unavailable. Requesting a paid plan creates a manual support request and no payment is collected.";
}
