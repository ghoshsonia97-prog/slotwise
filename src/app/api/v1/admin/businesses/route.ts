import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { requireApiPlatformAdmin } from "@/lib/auth/guards";
import { adminListBusinessesQuerySchema } from "@/schemas/admin";

export async function GET(request: NextRequest) {
  const { supabase, errorResponse } = await requireApiPlatformAdmin();
  if (errorResponse) {
    return errorResponse;
  }

  const rawParams = Object.fromEntries(request.nextUrl.searchParams.entries());
  const parsed = adminListBusinessesQuerySchema.safeParse(rawParams);
  if (!parsed.success) {
    return apiError("BAD_REQUEST", "Invalid query parameters.", 400, {
      issues: parsed.error.flatten().fieldErrors,
    });
  }

  const { status, q, page, limit } = parsed.data;
  const from = (page - 1) * limit;
  const to = from + limit - 1;

  const buildQuery = (includePublished: boolean) => {
    const selectClause = includePublished
      ? "id, name, slug, status, is_published, city, country, timezone, created_at, approved_at, owner:profiles!businesses_owner_id_fkey(id, full_name, email), category:categories(id, name, slug)"
      : "id, name, slug, status, city, country, timezone, created_at, approved_at, owner:profiles!businesses_owner_id_fkey(id, full_name, email), category:categories(id, name, slug)";

    let query = supabase
      .from("businesses")
      .select(selectClause, { count: "exact" })
      .order("created_at", { ascending: false })
      .range(from, to);

    if (status !== "all") {
      query = query.eq("status", status);
    }

    if (q && q.length > 0) {
      const escaped = q.replace(/[%_,]/g, "");
      if (escaped.length > 0) {
        query = query.or(`name.ilike.%${escaped}%,slug.ilike.%${escaped}%`);
      }
    }

    return query;
  };

  let { data, count, error } = await buildQuery(true);
  if (error?.code === "42703") {
    const fallback = await buildQuery(false);
    data = fallback.data;
    count = fallback.count;
    error = fallback.error;
  }

  if (error) {
    return apiError("INTERNAL_ERROR", "Unable to list businesses.", 500);
  }

  const normalized = (
    (data ?? []) as unknown as Array<Record<string, unknown>>
  ).map((row) => ({
    ...row,
    is_published: Boolean(row.is_published),
  }));

  return apiSuccess(
    { businesses: normalized },
    200,
    { page, limit, total: count ?? 0 },
  );
}
