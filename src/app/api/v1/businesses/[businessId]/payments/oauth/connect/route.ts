import { NextResponse, type NextRequest } from "next/server";
import {
  PRIVATE_NO_STORE_HEADERS,
  apiPrivateError,
  apiPrivateSuccess,
} from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { sanitizeNextPath } from "@/lib/auth/redirect";
import { isHttpsRequest } from "@/lib/security/headers";
import {
  RAZORPAY_OAUTH_NONCE_COOKIE,
  RAZORPAY_OAUTH_STATE_TTL_SECONDS,
  initiateBusinessRazorpayOAuth,
} from "@/lib/payments/oauth-service";
import { ensureRazorpayPaymentsEnabledResponse } from "@/app/api/v1/payments/feature";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const disabledRes = ensureRazorpayPaymentsEnabledResponse();
  if (disabledRes) {
    disabledRes.headers.set("Cache-Control", "private, no-store");
    return disabledRes;
  }

  const { businessId } = await context.params;
  const { user, business, errorResponse } = await requireApiBusinessAccess(
    businessId,
    { requireOwner: true, requireActiveBusiness: true },
  );
  if (errorResponse || !user || !business) {
    return errorResponse!;
  }

  try {
    const returnTo = sanitizeNextPath(
      request.nextUrl.searchParams.get("returnTo"),
      `/dashboard/${business.id}/settings`,
    );
    const { authorizeUrl, nonce, maxAgeSeconds } =
      initiateBusinessRazorpayOAuth({
        businessId: business.id,
        userId: user.id,
        returnTo,
      });

    if (!nonce?.trim()) {
      throw new Error("OAUTH_NONCE_GENERATION_FAILED");
    }

    const response =
      request.nextUrl.searchParams.get("redirect") === "1"
        ? NextResponse.redirect(authorizeUrl, {
            status: 302,
            headers: PRIVATE_NO_STORE_HEADERS,
          })
        : apiPrivateSuccess({ authorizeUrl });

    response.cookies.set({
      name: RAZORPAY_OAUTH_NONCE_COOKIE,
      value: nonce,
      httpOnly: true,
      sameSite: "lax",
      secure: isHttpsRequest(request) || process.env.NODE_ENV === "production",
      path: "/api/v1/payments/oauth/callback",
      maxAge: maxAgeSeconds ?? RAZORPAY_OAUTH_STATE_TTL_SECONDS,
    });

    return response;
  } catch (err) {
    console.error("[payments/oauth/connect] Failed:", err);
    return apiPrivateError(
      "INTERNAL_ERROR",
      "Unable to initialize Razorpay Partner connection.",
      500,
    );
  }
}
