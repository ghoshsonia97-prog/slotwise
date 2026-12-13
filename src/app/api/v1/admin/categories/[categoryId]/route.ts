import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { requireApiPlatformAdmin } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { adminUpdateCategorySchema } from "@/schemas/admin";
import { uuidSchema } from "@/schemas/common";
import type { Json, TablesUpdate } from "@/types/database";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ categoryId: string }> },
) {
  const { user, supabase, errorResponse } = await requireApiPlatformAdmin();
  if (errorResponse || !user) {
    return errorResponse!;
  }

  const { categoryId } = await context.params;
  const idCheck = uuidSchema.safeParse(categoryId);
  if (!idCheck.success) {
    return apiError("BAD_REQUEST", "Invalid category ID.", 400);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = adminUpdateCategorySchema.safeParse(body);
  if (!parsed.success) {
    return apiError("BAD_REQUEST", "Validation failed.", 400, {
      issues: parsed.error.flatten().fieldErrors,
    });
  }

  const updates: TablesUpdate<"categories"> = {};
  if (parsed.data.name !== undefined) updates.name = parsed.data.name;
  if (parsed.data.sortOrder !== undefined)
    updates.sort_order = parsed.data.sortOrder;
  if (parsed.data.isActive !== undefined)
    updates.is_active = parsed.data.isActive;

  const { data, error } = await supabase
    .from("categories")
    .update(updates)
    .eq("id", idCheck.data)
    .select("*")
    .maybeSingle();

  if (error) {
    return apiError("INTERNAL_ERROR", "Unable to update category.", 500);
  }
  if (!data) {
    return apiError("NOT_FOUND", "Category not found.", 404);
  }

  const admin = createSupabaseAdminClient();
  await admin.from("audit_logs").insert({
    actor_id: user.id,
    action: "category.updated",
    target_type: "category",
    target_id: data.id,
    metadata: updates as Json,
  });

  return apiSuccess({ category: data });
}
