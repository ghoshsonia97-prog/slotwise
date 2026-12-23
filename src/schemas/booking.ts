import { z } from "zod";
import { isoDateSchema, uuidSchema } from "@/schemas/common";

export const availabilityQuerySchema = z.object({
  serviceId: uuidSchema,
  date: isoDateSchema,
  staffId: uuidSchema.optional(),
});

export const createBookingSchema = z.object({
  businessId: uuidSchema,
  serviceId: uuidSchema,
  staffId: uuidSchema
    .nullish()
    .transform((val) => (val ? val : null)),
  startAt: z
    .string()
    .datetime({ offset: true, message: "Select a valid appointment time." }),
  customerName: z
    .string()
    .trim()
    .min(2, "Full name must be at least 2 characters.")
    .max(120, "Full name must be at most 120 characters."),
  customerEmail: z
    .string()
    .trim()
    .email("Enter a valid email address.")
    .max(254, "Email address is too long."),
  customerPhone: z
    .string()
    .trim()
    .min(7, "Enter a valid phone number.")
    .max(30, "Phone number must be at most 30 characters.")
    .regex(
      /^[+0-9()\-\s.]{7,30}$/,
      "Phone number may only contain digits, spaces, +, -, and parentheses.",
    ),
  notes: z
    .string()
    .trim()
    .max(500, "Notes must be at most 500 characters.")
    .nullish()
    .transform((val) => (val && val.length > 0 ? val : null)),
});

export const rescheduleAppointmentSchema = z.object({
  startAt: z
    .string()
    .datetime({ offset: true, message: "Select a valid appointment time." }),
  staffId: uuidSchema
    .nullish()
    .transform((val) => (val ? val : null)),
});

export type CreateBookingFormValues = z.input<typeof createBookingSchema>;
export type CreateBookingInput = z.infer<typeof createBookingSchema>;
export type RescheduleAppointmentInput = z.infer<
  typeof rescheduleAppointmentSchema
>;
