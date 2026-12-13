import { z } from "zod";
import { paginationSchema, slugSchema } from "@/schemas/common";

export const adminBusinessStatusValues = [
  "pending_verification",
  "active",
  "suspended",
  "archived",
] as const;

export const adminUpdateBusinessStatusSchema = z.object({
  status: z.enum(["active", "suspended", "archived"]),
  reason: z
    .string()
    .trim()
    .max(500, "Reason must be at most 500 characters.")
    .optional()
    .transform((val) => (val && val.length > 0 ? val : null)),
});

export const adminListBusinessesQuerySchema = paginationSchema.extend({
  status: z
    .enum(["all", "pending_verification", "active", "suspended", "archived"])
    .default("all"),
  q: z.string().trim().max(100).optional(),
});

export const adminCreateCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Category name must be at least 2 characters.")
    .max(80, "Category name must be at most 80 characters."),
  slug: slugSchema.regex(/^[a-z0-9-]+$/, "Invalid category slug."),
  sortOrder: z.coerce.number().int().min(0).max(9999).default(10),
  isActive: z.boolean().default(true),
});

export const adminUpdateCategorySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Category name must be at least 2 characters.")
      .max(80, "Category name must be at most 80 characters.")
      .optional(),
    sortOrder: z.coerce.number().int().min(0).max(9999).optional(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (val) =>
      val.name !== undefined ||
      val.sortOrder !== undefined ||
      val.isActive !== undefined,
    { message: "Provide at least one field to update." },
  );

export type AdminUpdateBusinessStatusInput = z.infer<
  typeof adminUpdateBusinessStatusSchema
>;
export type AdminCreateCategoryInput = z.infer<
  typeof adminCreateCategorySchema
>;
export type AdminUpdateCategoryInput = z.infer<
  typeof adminUpdateCategorySchema
>;
