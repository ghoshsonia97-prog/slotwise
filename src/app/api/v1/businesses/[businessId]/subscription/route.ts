import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { loadBusinessSubscriptionOverview } from "@/lib/subscriptions/entitlements";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { businessId } = await context.params;
  const { business, membership, errorResponse } =
    await requireApiBusinessAccess(businessId);

  if (errorResponse || !business || !membership) {
    return errorResponse!;
  }

  try {
    const admin = createSupabaseAdminClient();
    const overview = await loadBusinessSubscriptionOverview(
      admin,
      business.id,
      business.owner_id,
      business.timezone,
    );
    return NextResponse.json(
      { data: { ...overview, isOwner: membership.role === "owner" } },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error("[subscription/get] Failed:", err);
    return apiError(
      "INTERNAL_ERROR",
      "Unable to load subscription details.",
      500,
    );
  }
}
