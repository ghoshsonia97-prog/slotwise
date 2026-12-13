import { z } from "zod";
import { ianaTimezoneSchema } from "@/schemas/common";

export const updateProfileSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, "Full name must be at least 2 characters.")
    .max(100, "Full name must be at most 100 characters."),
  phone: z
    .string()
    .trim()
    .max(30, "Phone number is too long.")
    .nullish()
    .transform((val) => (val && val.length > 0 ? val : null)),
  preferredTimezone: ianaTimezoneSchema,
  emailRemindersEnabled: z.boolean(),
});

export type UpdateProfileFormValues = z.input<typeof updateProfileSchema>;
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
