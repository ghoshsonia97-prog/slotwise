import { z } from "zod";
import {
  ianaTimezoneSchema,
  isoDateSchema,
  slugSchema,
  uuidSchema,
} from "@/schemas/common";

const optionalTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Must be at most ${max} characters.`)
    .nullish()
    .transform((val) => (val && val.length > 0 ? val : null));

const optionalEmailSchema = z
  .string()
  .trim()
  .max(254, "Email address must be at most 254 characters.")
  .refine(
    (val) => val.length === 0 || z.string().email().safeParse(val).success,
    "Enter a valid business email address.",
  )
  .nullish()
  .transform((val) => (val && val.length > 0 ? val : null));

export const businessProfileFieldsSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Business name must be at least 2 characters.")
    .max(120, "Business name must be at most 120 characters."),
  categoryId: uuidSchema,
  timezone: ianaTimezoneSchema,
  description: optionalTrimmed(1000),
  phone: optionalTrimmed(30),
  email: optionalEmailSchema,
  addressLine1: optionalTrimmed(200),
  city: optionalTrimmed(100),
  state: optionalTrimmed(100),
  postalCode: optionalTrimmed(20),
  country: z
    .string()
    .trim()
    .length(2, "Use a 2-letter country code (e.g. US, IN).")
    .toUpperCase()
    .default("US"),
});

export const brandColorSchema = z.preprocess(
  (val) => (typeof val === "string" && val.trim() === "" ? null : val),
  z
    .string()
    .trim()
    .regex(/^#[0-9A-Fa-f]{6}$/, "Use a 6-digit hex color such as #4338CA.")
    .nullish()
    .transform((val) => (val ? val.toUpperCase() : null)),
);

export const storefrontLayoutSchema = z.enum(["classic", "compact"]);

export const createBusinessSchema = businessProfileFieldsSchema.extend({
  slug: slugSchema,
  referralCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{6,20}$/, "Referral code must be 6–20 uppercase letters or numbers.")
    .optional()
    .or(z.literal("").transform(() => undefined)),
});

export const SLOT_INTERVAL_VALUES = [5, 10, 15, 20, 30, 60] as const;

export const businessPoliciesSchema = z.object({
  slotIntervalMinutes: z.coerce
    .number()
    .int()
    .refine(
      (v) => (SLOT_INTERVAL_VALUES as readonly number[]).includes(v),
      "Slot interval must be 5, 10, 15, 20, 30, or 60 minutes.",
    ),
  minBookingNoticeMinutes: z.coerce
    .number()
    .int()
    .min(0, "Minimum notice cannot be negative.")
    .max(10080, "Minimum notice must be at most 7 days (10,080 minutes)."),
  maxBookingAdvanceDays: z.coerce
    .number()
    .int()
    .min(1, "Advance booking window must be at least 1 day.")
    .max(365, "Advance booking window must be at most 365 days."),
  cancellationCutoffMinutes: z.coerce
    .number()
    .int()
    .min(0, "Cancellation cutoff cannot be negative.")
    .max(10080, "Cancellation cutoff must be at most 7 days."),
  checkinWindowBeforeMinutes: z.coerce
    .number()
    .int()
    .min(5, "Check-in window must be at least 5 minutes.")
    .max(180, "Check-in window must be at most 180 minutes."),
  checkinGraceAfterMinutes: z.coerce
    .number()
    .int()
    .min(0, "Grace window cannot be negative.")
    .max(120, "Grace window must be at most 120 minutes."),
  walkInQueueEnabled: z.boolean(),
  prioritizeCheckedInAppointments: z.boolean(),
  maxDailyQueueSize: z
    .union([z.string(), z.number(), z.null(), z.undefined()])
    .transform((val) => {
      if (val === null || val === undefined) return null;
      const str = String(val).trim();
      if (str === "") return null;
      return Number(str);
    })
    .refine(
      (val) => val === null || (Number.isInteger(val) && val > 0 && val <= 10000),
      "Max daily queue size must be blank or a positive whole number up to 10,000.",
    ),
  requireAccountForBooking: z.boolean(),
  autoConfirmBookings: z.boolean(),
  isPublished: z.boolean().optional(),
  notifyOwnerNewBooking: z.boolean().optional(),
  notifyOwnerCancellation: z.boolean().optional(),
  notifyOwnerPendingRequest: z.boolean().optional(),
  notifyOwnerUpcomingReminder: z.boolean().optional(),
  sendCustomer24hReminder: z.boolean().optional(),
  sendCustomer1hReminder: z.boolean().optional(),
  brandColor: brandColorSchema.optional(),
  storefrontTagline: optionalTrimmed(120),
  storefrontLayout: storefrontLayoutSchema.optional(),
});

export const updateBusinessSettingsSchema = businessProfileFieldsSchema.merge(
  businessPoliciesSchema.partial(),
);

const timeHHMMSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM 24-hour time.");

export const businessHourItemSchema = z
  .object({
    dayOfWeek: z.coerce.number().int().min(0).max(6),
    isClosed: z.boolean(),
    openTime: timeHHMMSchema.nullable().optional(),
    closeTime: timeHHMMSchema.nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.isClosed) {
      return;
    }
    if (!val.openTime || !val.closeTime) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Open and close times are required for open days.",
      });
      return;
    }
    if (val.closeTime <= val.openTime) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Closing time must be later than opening time.",
      });
    }
  });

export const updateBusinessHoursSchema = z.object({
  hours: z
    .array(businessHourItemSchema)
    .length(7, "Operating hours must include all 7 days of the week."),
});

export const createBusinessClosureSchema = z.object({
  closureDate: isoDateSchema,
  reason: optionalTrimmed(200),
});

const servicePriceSchema = z.coerce
  .number()
  .refine(Number.isFinite, "Enter a valid numeric price.")
  .min(0, "Price cannot be negative.")
  .max(999999.99, "Price is too large.")
  .refine(
    (v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6,
    "Price may have at most 2 decimal places.",
  );

const serviceCurrencySchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{3}$/, "Currency must be a 3-letter code (e.g. INR, USD).")
  .transform((v) => v.toUpperCase());

const serviceBaseShape = {
  name: z
    .string()
    .trim()
    .min(2, "Service name must be at least 2 characters.")
    .max(120, "Service name must be at most 120 characters."),
  description: optionalTrimmed(500),
  durationMinutes: z.coerce
    .number()
    .int()
    .min(5, "Duration must be at least 5 minutes.")
    .max(480, "Duration must be at most 480 minutes."),
  bufferBeforeMinutes: z.coerce
    .number()
    .int()
    .min(0, "Buffer before cannot be negative.")
    .max(120, "Buffer before must be at most 120 minutes."),
  bufferAfterMinutes: z.coerce
    .number()
    .int()
    .min(0, "Buffer after cannot be negative.")
    .max(120, "Buffer after must be at most 120 minutes."),
  price: servicePriceSchema,
  currency: serviceCurrencySchema,
  mode: z.enum(["appointment_only", "queue_only", "both"]),
  queuePrefix: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{1,3}$/, "Queue prefix must be 1–3 letters or digits.")
    .transform((v) => v.toUpperCase()),
  isActive: z.boolean(),
};

export const createServiceSchema = z.object({
  ...serviceBaseShape,
  bufferBeforeMinutes: serviceBaseShape.bufferBeforeMinutes.default(0),
  bufferAfterMinutes: serviceBaseShape.bufferAfterMinutes.default(0),
  price: servicePriceSchema.default(0),
  currency: serviceCurrencySchema.default("INR"),
  mode: serviceBaseShape.mode.default("both"),
  queuePrefix: serviceBaseShape.queuePrefix.default("A"),
  isActive: serviceBaseShape.isActive.default(true),
});

// Keep update schema free of .default() so partial PATCHes (e.g. toggling isActive)
// never overwrite existing currency, price, buffers, or mode.
export const updateServiceSchema = z
  .object(serviceBaseShape)
  .partial()
  .refine(
    (obj) => Object.keys(obj).length > 0,
    "At least one service field is required.",
  );

export const updateAppointmentStatusSchema = z.object({
  status: z.enum([
    "confirmed",
    "checked_in",
    "in_progress",
    "completed",
    "cancelled",
    "no_show",
  ]),
  cancellationReason: optionalTrimmed(300),
});

export type CreateBusinessFormValues = z.input<typeof createBusinessSchema>;
export type CreateBusinessInput = z.infer<typeof createBusinessSchema>;
export type UpdateBusinessSettingsFormValues = z.input<
  typeof updateBusinessSettingsSchema
>;
export type UpdateBusinessSettingsInput = z.infer<
  typeof updateBusinessSettingsSchema
>;
export type CreateServiceFormValues = z.input<typeof createServiceSchema>;
export type CreateServiceInput = z.infer<typeof createServiceSchema>;
