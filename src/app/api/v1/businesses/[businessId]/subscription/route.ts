import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { loadBusinessSubscriptionOverview } from "@/lib/subscriptions/entitlements";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { businessId } = await context.params;
  const { business, membership, errorResponse } =
    await requireApiBusinessAccess(businessId, { requireOwner: true });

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
    return apiPrivateSuccess({ ...overview, isOwner: true });
  } catch (err) {
    console.error("[subscription/get] Failed:", err);
    return apiPrivateError(
      "INTERNAL_ERROR",
      "Unable to load subscription details.",
      500,
    );
  }
}
