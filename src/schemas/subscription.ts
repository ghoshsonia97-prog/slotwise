import { z } from "zod";
import { uuidSchema } from "@/schemas/common";

export const billingIntervalSchema = z.enum(["monthly", "annual"]);

export const subscriptionStatusSchema = z.enum([
  "trialing",
  "active",
  "past_due",
  "cancelled",
  "expired",
  "incomplete",
]);

export const changeSubscriptionPlanSchema = z.object({
  planSlug: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{1,40}$/, "Invalid subscription plan identifier."),
  billingInterval: billingIntervalSchema.default("monthly"),
});

export const cancelSubscriptionSchema = z.object({
  immediate: z.boolean().optional().default(false),
  reason: z
    .string()
    .trim()
    .max(300, "Cancellation reason must be at most 300 characters.")
    .optional(),
});

export const cancelSubscriptionInvoiceSchema = z.object({
  reason: z
    .string()
    .trim()
    .max(300, "Cancellation reason must be at most 300 characters.")
    .optional(),
});

export const adminUpdatePlanSchema = z.object({
  planId: uuidSchema,
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().min(5).max(300),
  monthlyPriceSubunits: z.coerce.number().int().min(0).max(100_000_000),
  annualPriceSubunits: z.coerce.number().int().min(0).max(1_000_000_000),
  isPublic: z.boolean(),
  isActive: z.boolean(),
  isCustomStartingAt: z.boolean(),
  features: z.array(z.string().trim().min(2).max(160)).max(20),
  entitlements: z.object({
    max_monthly_appointments: z.coerce
      .number()
      .int()
      .min(1)
      .max(1_000_000)
      .nullable(),
    max_staff_members: z.coerce.number().int().min(1).max(1000).nullable(),
    analytics_tier: z.enum(["basic", "standard", "advanced", "custom"]),
    custom_branding: z.boolean(),
    automated_reminders: z.boolean(),
    priority_support: z.boolean(),
  }),
});

export const adminUpdateBillingSettingsSchema = z.object({
  defaultTrialDays: z.coerce.number().int().min(1).max(90),
  gracePeriodDays: z.coerce.number().int().min(0).max(30),
  enforcePlanLimits: z.boolean(),
});

export const adminSubscriptionOverrideSchema = z.object({
  planSlug: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{1,40}$/, "Invalid plan slug."),
  billingInterval: billingIntervalSchema.default("monthly"),
  status: subscriptionStatusSchema,
  periodDays: z.coerce.number().int().min(1).max(3650).optional().default(30),
  reason: z
    .string()
    .trim()
    .min(5, "Audit reason must be at least 5 characters.")
    .max(500, "Audit reason must be at most 500 characters."),
});

export const referralCodeInputSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{6,20}$/, "Referral code must be 6–20 uppercase letters or numbers.")
  .optional()
  .or(z.literal("").transform(() => undefined));
