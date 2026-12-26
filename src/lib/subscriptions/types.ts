import type {
  ReferralConversionStatus,
  StorefrontLayoutMode,
  SubscriptionBillingInterval,
  SubscriptionInvoiceStatus,
  SubscriptionStatus,
} from "@/types/database";

export type AnalyticsTier = "basic" | "standard" | "advanced" | "custom";

export interface PlanEntitlements {
  max_monthly_appointments: number | null;
  max_staff_members: number | null;
  analytics_tier: AnalyticsTier;
  custom_branding: boolean;
  automated_reminders: boolean;
  priority_support: boolean;
}

export interface SubscriptionPlanRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  monthly_price_subunits: number;
  annual_price_subunits: number;
  currency: string;
  is_public: boolean;
  is_active: boolean;
  is_custom_starting_at: boolean;
  sort_order: number;
  features: string[];
  entitlements: PlanEntitlements;
}

export interface PlatformBillingSettingsRecord {
  default_trial_days: number;
  grace_period_days: number;
  enforce_plan_limits: boolean;
}

export interface BusinessSubscriptionRecord {
  id: string;
  business_id: string;
  owner_id: string;
  plan_id: string;
  pending_plan_id: string | null;
  billing_interval: SubscriptionBillingInterval;
  status: SubscriptionStatus;
  trial_starts_at: string | null;
  trial_ends_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  grace_ends_at: string | null;
  cancel_at_period_end: boolean;
  cancelled_at: string | null;
  expired_at: string | null;
  provider: string | null;
  created_at: string;
  updated_at: string;
}

export interface SubscriptionInvoiceRecord {
  id: string;
  invoice_number: string;
  business_id: string;
  subscription_id: string;
  plan_id: string;
  billing_interval: SubscriptionBillingInterval;
  amount_subunits: number;
  currency: string;
  status: SubscriptionInvoiceStatus;
  issued_at: string;
  paid_at: string | null;
  period_start: string | null;
  period_end: string | null;
}

export interface BusinessSubscriptionOverview {
  schemaReady: boolean;
  billingEnabled: boolean;
  settings: PlatformBillingSettingsRecord;
  subscription: BusinessSubscriptionRecord | null;
  effectivePlan: SubscriptionPlanRecord;
  pendingPlan: SubscriptionPlanRecord | null;
  allPlans: SubscriptionPlanRecord[];
  trialEligibleForOwner: boolean;
  trialDaysRemaining: number | null;
  inGracePeriod: boolean;
  usage: {
    monthlyAppointments: number;
    activeStaffCount: number;
  };
  entitlements: PlanEntitlements;
  invoices: SubscriptionInvoiceRecord[];
}

export interface BusinessServicePopularityItem {
  serviceName: string;
  bookings: number;
  completed: number;
  bookedAmountSubunits?: number;
  currency?: string;
}

export interface BusinessRevenueAnalytics {
  hasVerifiedPayments: boolean;
  currency: string;
  bookedRevenueSubunits: number;
  collectedRevenueSubunits: number;
  refundedRevenueSubunits: number;
  outstandingRevenueSubunits: number;
  successfulPaymentsCount: number;
  refundedPaymentsCount: number;
  monthlyRevenueTrends: Array<{
    month: string;
    label: string;
    bookedSubunits: number;
    collectedSubunits: number;
    refundedSubunits: number;
  }>;
}

export interface BusinessEnhancedAnalytics {
  totalAppointments: number;
  completedAppointments: number;
  cancelledAppointments: number;
  upcomingAppointments: number;
  newCustomers: number;
  repeatCustomers: number;
  servicePopularity: BusinessServicePopularityItem[];
  monthlyTrends: Array<{
    month: string;
    label: string;
    total: number;
    completed: number;
    cancelled: number;
  }>;
  revenue: BusinessRevenueAnalytics | null;
}

export interface AdminSaasOverviewMetrics {
  schemaReady: boolean;
  billingEnabled: boolean;
  settings: PlatformBillingSettingsRecord;
  summary: {
    totalBusinesses: number;
    activeBusinesses: number;
    trialBusinesses: number;
    paidSubscribers: number;
    cancelledSubscriptions: number;
    expiredSubscriptions: number;
    pastDueSubscriptions: number;
    incompleteSubscriptions: number;
    mrrSubunits: number;
    arrSubunits: number;
    monthlySubscriptionRevenueSubunits: number;
    conversionRatePercent: number;
    churnRatePercent: number;
    currency: string;
  };
  planDistribution: Array<{
    planSlug: string;
    planName: string;
    count: number;
    mrrSubunits: number;
  }>;
  registrationTrends: Array<{
    month: string;
    label: string;
    registrations: number;
  }>;
  referralSummary: {
    totalReferralCodes: number;
    totalReferredRegistrations: number;
    activatedReferrals: number;
    convertedPaidReferrals: number;
  };
}

export interface StorefrontBrandingConfig {
  brandColor: string | null;
  storefrontTagline: string | null;
  storefrontLayout: StorefrontLayoutMode;
}

export type ReferralConversionSummary = {
  id: string;
  referral_code: string;
  status: ReferralConversionStatus;
  activated_at: string | null;
  converted_at: string | null;
  created_at: string;
};
