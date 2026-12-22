import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import {
  asPaymentAdminBridge,
  disconnectBusinessRazorpayAccount,
} from "@/lib/payments/oauth-service";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { ensureRazorpayPaymentsEnabledResponse } from "@/app/api/v1/payments/feature";

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const disabledRes = ensureRazorpayPaymentsEnabledResponse();
  if (disabledRes) return disabledRes;

  const { businessId } = await context.params;
  const { user, business, errorResponse } = await requireApiBusinessAccess(
    businessId,
    { requireOwner: true },
  );
  if (errorResponse || !user || !business) {
    return errorResponse!;
  }

  try {
    const admin = asPaymentAdminBridge(createSupabaseAdminClient());
    await disconnectBusinessRazorpayAccount(
      { businessId: business.id, actorId: user.id },
      admin,
    );
    return apiSuccess({ disconnected: true });
  } catch (err) {
    console.error("[payments/oauth/disconnect] Failed:", err);
    return apiError(
      "INTERNAL_ERROR",
      "Unable to disconnect Razorpay account.",
      500,
    );
  }
}
