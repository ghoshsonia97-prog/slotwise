import { apiError, apiSuccess } from "@/lib/api-response";
import { requireApiPlatformAdmin } from "@/lib/auth/guards";

export async function GET() {
  const { supabase, errorResponse } = await requireApiPlatformAdmin();
  if (errorResponse) {
    return errorResponse;
  }

  const [pendingRes, activeRes, suspendedRes, archivedRes, categoriesRes] =
    await Promise.all([
      supabase
        .from("businesses")
        .select("id", { count: "exact", head: true })
        .eq("status", "pending_verification"),
      supabase
        .from("businesses")
        .select("id", { count: "exact", head: true })
        .eq("status", "active"),
      supabase
        .from("businesses")
        .select("id", { count: "exact", head: true })
        .eq("status", "suspended"),
      supabase
        .from("businesses")
        .select("id", { count: "exact", head: true })
        .eq("status", "archived"),
      supabase
        .from("categories")
        .select("id", { count: "exact", head: true })
        .eq("is_active", true),
    ]);

  if (
    pendingRes.error ||
    activeRes.error ||
    suspendedRes.error ||
    archivedRes.error ||
    categoriesRes.error
  ) {
    return apiError("INTERNAL_ERROR", "Unable to load admin overview.", 500);
  }

  const pending = pendingRes.count ?? 0;
  const active = activeRes.count ?? 0;
  const suspended = suspendedRes.count ?? 0;
  const archived = archivedRes.count ?? 0;

  return apiSuccess({
    businesses: {
      pending,
      active,
      suspended,
      archived,
      total: pending + active + suspended + archived,
    },
    activeCategories: categoriesRes.count ?? 0,
  });
}
