import { z } from "zod";
import { uuidSchema } from "@/schemas/common";
import { createBookingSchema } from "@/schemas/booking";

export const paymentCheckoutSchema = createBookingSchema.extend({
  idempotencyKey: z
    .string()
    .trim()
    .min(8, "Checkout idempotency key is required.")
    .max(128, "Checkout idempotency key is too long.")
    .regex(/^[A-Za-z0-9_.:-]+$/, "Invalid idempotency key format."),
});

export const paymentVerifySchema = z.object({
  appointmentId: uuidSchema,
  razorpayOrderId: z
    .string()
    .trim()
    .min(6, "Order ID is required.")
    .max(100),
  razorpayPaymentId: z
    .string()
    .trim()
    .min(6, "Payment ID is required.")
    .max(100),
  razorpaySignature: z
    .string()
    .trim()
    .min(16, "Payment signature is required.")
    .max(256),
});

export const paymentCancelSchema = z.object({
  appointmentId: uuidSchema,
  providerOrderId: z.string().trim().min(6).max(100),
  reason: z
    .string()
    .trim()
    .max(300)
    .optional(),
});

export const paymentRefundSchema = z.object({
  amountSubunits: z.coerce
    .number()
    .int("Refund amount must be a whole integer in minor currency units.")
    .positive("Refund amount must be greater than zero.")
    .max(500_000_000, "Refund amount exceeds system maximum.")
    .optional(),
  reason: z
    .string()
    .trim()
    .min(3, "Provide a brief reason for the refund.")
    .max(300),
});

export const oauthCallbackQuerySchema = z.object({
  code: z.string().trim().min(1).max(1024).optional(),
  state: z.string().trim().min(16).max(2048),
  error: z.string().trim().max(200).optional(),
  error_description: z.string().trim().max(500).optional(),
});

export type PaymentCheckoutInput = z.infer<typeof paymentCheckoutSchema>;
export type PaymentVerifyInput = z.infer<typeof paymentVerifySchema>;
export type PaymentCancelInput = z.infer<typeof paymentCancelSchema>;
export type PaymentRefundInput = z.infer<typeof paymentRefundSchema>;
