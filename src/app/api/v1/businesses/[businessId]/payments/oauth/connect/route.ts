import { NextResponse, type NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { initiateBusinessRazorpayOAuth } from "@/lib/payments/oauth-service";
import { ensureRazorpayPaymentsEnabledResponse } from "@/app/api/v1/payments/feature";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const disabledRes = ensureRazorpayPaymentsEnabledResponse();
  if (disabledRes) return disabledRes;

  const { businessId } = await context.params;
  const { user, business, errorResponse } = await requireApiBusinessAccess(
    businessId,
    { requireOwner: true, requireActiveBusiness: true },
  );
  if (errorResponse || !user || !business) {
    return errorResponse!;
  }

  try {
    const returnTo =
      request.nextUrl.searchParams.get("returnTo") ??
      `/dashboard/${business.id}/settings`;
    const { authorizeUrl } = initiateBusinessRazorpayOAuth({
      businessId: business.id,
      userId: user.id,
      returnTo,
    });

    if (request.nextUrl.searchParams.get("redirect") === "1") {
      return NextResponse.redirect(authorizeUrl, 302);
    }

    return apiSuccess({ authorizeUrl });
  } catch (err) {
    console.error("[payments/oauth/connect] Failed:", err);
    return apiError(
      "INTERNAL_ERROR",
      "Unable to initialize Razorpay Partner connection.",
      500,
    );
  }
}
