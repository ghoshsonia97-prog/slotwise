import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { requireApiPlatformAdmin } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { adminCreateCategorySchema } from "@/schemas/admin";

export async function GET() {
  const { supabase, errorResponse } = await requireApiPlatformAdmin();
  if (errorResponse) {
    return errorResponse;
  }

  const { data, error } = await supabase
    .from("categories")
    .select("*")
    .order("sort_order", { ascending: true })
    .order("name", { ascending: true });

  if (error) {
    return apiError("INTERNAL_ERROR", "Unable to list categories.", 500);
  }

  return apiSuccess({ categories: data ?? [] });
}

export async function POST(request: NextRequest) {
  const { user, supabase, errorResponse } = await requireApiPlatformAdmin();
  if (errorResponse || !user) {
    return errorResponse!;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = adminCreateCategorySchema.safeParse(body);
  if (!parsed.success) {
    return apiError("BAD_REQUEST", "Validation failed.", 400, {
      issues: parsed.error.flatten().fieldErrors,
    });
  }

  const { data, error } = await supabase
    .from("categories")
    .insert({
      name: parsed.data.name,
      slug: parsed.data.slug,
      sort_order: parsed.data.sortOrder,
      is_active: parsed.data.isActive,
    })
    .select("*")
    .single();

  if (error) {
    if (error.code === "23505") {
      return apiError(
        "SLOT_CONFLICT",
        "A category with this slug already exists.",
        409,
      );
    }
    return apiError("INTERNAL_ERROR", "Unable to create category.", 500);
  }

  const admin = createSupabaseAdminClient();
  await admin.from("audit_logs").insert({
    actor_id: user.id,
    action: "category.created",
    target_type: "category",
    target_id: data.id,
    metadata: { name: data.name, slug: data.slug },
  });

  return apiSuccess({ category: data }, 201);
}
