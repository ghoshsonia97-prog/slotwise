import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { reactivateBusinessSubscription } from "@/lib/subscriptions/lifecycle";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { businessId } = await context.params;
  const { user, business, errorResponse } = await requireApiBusinessAccess(
    businessId,
    { requireOwner: true },
  );
  if (errorResponse || !user || !business) {
    return errorResponse!;
  }

  try {
    const admin = createSupabaseAdminClient();
    const result = await reactivateBusinessSubscription(admin, {
      businessId: business.id,
      actorId: user.id,
    });
    if (!result.reactivated) {
      return apiError(
        "POLICY_VIOLATION",
        "Only cancelled or expired subscriptions can be reactivated.",
        409,
      );
    }
    return apiSuccess(result);
  } catch (err) {
    console.error("[subscription/reactivate] Failed:", err);
    return apiError("INTERNAL_ERROR", "Unable to reactivate subscription.", 500);
  }
}
