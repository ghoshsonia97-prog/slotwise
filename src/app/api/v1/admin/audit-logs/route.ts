import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { requireApiPlatformAdmin } from "@/lib/auth/guards";
import { paginationSchema } from "@/schemas/common";

export async function GET(request: NextRequest) {
  const { supabase, errorResponse } = await requireApiPlatformAdmin();
  if (errorResponse) {
    return errorResponse;
  }

  const rawParams = Object.fromEntries(request.nextUrl.searchParams.entries());
  const parsed = paginationSchema.safeParse(rawParams);
  if (!parsed.success) {
    return apiError("BAD_REQUEST", "Invalid pagination parameters.", 400);
  }

  const { page, limit } = parsed.data;
  const from = (page - 1) * limit;
  const to = from + limit - 1;

  const { data, count, error } = await supabase
    .from("audit_logs")
    .select(
      "id, business_id, actor_id, action, target_type, target_id, metadata, created_at, actor:profiles!audit_logs_actor_id_fkey(full_name, email)",
      { count: "exact" },
    )
    .order("created_at", { ascending: false })
    .range(from, to);

  if (error) {
    return apiError("INTERNAL_ERROR", "Unable to load audit logs.", 500);
  }

  return apiSuccess(
    { logs: data ?? [] },
    200,
    { page, limit, total: count ?? 0 },
  );
}
