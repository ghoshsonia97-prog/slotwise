import { z } from "zod";

const emailSchema = z.string().trim().email("Enter a valid email address.");

const optionalShortText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Must be at most ${max} characters.`)
    .nullish()
    .transform((val) => {
      if (val === undefined) return undefined;
      return val && val.length > 0 ? val : null;
    });

export const createStaffInviteSchema = z.object({
  email: emailSchema,
  role: z.enum(["staff", "owner"]).default("staff"),
});

// Intentionally omits `role` so owners cannot mutate member roles after invite
// acceptance without database migration-14A restrictions.
export const updateTeamMemberSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(2, "Display name must be at least 2 characters.")
      .max(120, "Display name must be at most 120 characters.")
      .optional(),
    jobTitle: optionalShortText(100),
    counterLabel: optionalShortText(40),
    isActive: z.boolean().optional(),
    isAcceptingQueue: z.boolean().optional(),
  })
  .refine(
    (obj) => Object.values(obj).some((val) => val !== undefined),
    "At least one team member field must be provided.",
  );

export const acceptStaffInviteSchema = z.object({
  token: z
    .string()
    .trim()
    .regex(/^[a-fA-F0-9]{32,128}$/, "Invalid or malformed invitation token."),
  displayName: z
    .string()
    .trim()
    .min(2, "Display name must be at least 2 characters.")
    .max(120, "Display name must be at most 120 characters.")
    .optional(),
});

export type CreateStaffInviteInput = z.infer<typeof createStaffInviteSchema>;
export type UpdateTeamMemberInput = z.infer<typeof updateTeamMemberSchema>;
export type AcceptStaffInviteInput = z.infer<typeof acceptStaffInviteSchema>;
