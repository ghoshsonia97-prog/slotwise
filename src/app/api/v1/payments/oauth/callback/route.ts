import { NextResponse, connection, type NextRequest } from "next/server";
import { PRIVATE_NO_STORE_HEADERS } from "@/lib/api-response";
import { requireApiUser } from "@/lib/auth/guards";
import { sanitizeNextPath } from "@/lib/auth/redirect";
import { isHttpsRequest } from "@/lib/security/headers";
import {
  RAZORPAY_OAUTH_NONCE_COOKIE,
  asPaymentAdminBridge,
  completeBusinessRazorpayOAuthCallback,
} from "@/lib/payments/oauth-service";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { oauthCallbackQuerySchema } from "@/schemas/payment";
import { getPublicEnv } from "@/schemas/env";
import { isRazorpayPaymentsEnabled } from "@/schemas/server-env";

function buildRedirect(
  path: string,
  request: NextRequest,
  options?: { clearNonceCookie?: boolean },
): NextResponse {
  const { NEXT_PUBLIC_APP_URL } = getPublicEnv();
  const base = NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  const safePath = sanitizeNextPath(path, "/dashboard");
  const response = NextResponse.redirect(`${base}${safePath}`, {
    status: 302,
    headers: PRIVATE_NO_STORE_HEADERS,
  });

  if (options?.clearNonceCookie) {
    response.cookies.set({
      name: RAZORPAY_OAUTH_NONCE_COOKIE,
      value: "",
      httpOnly: true,
      sameSite: "lax",
      secure: isHttpsRequest(request) || process.env.NODE_ENV === "production",
      path: "/api/v1/payments/oauth/callback",
      maxAge: 0,
    });
  }

  return response;
}

export async function GET(request: NextRequest) {
  await connection();
  if (!isRazorpayPaymentsEnabled()) {
    return buildRedirect(
      "/dashboard?razorpay_error=payments_disabled",
      request,
    );
  }

  const { user, errorResponse } = await requireApiUser();
  if (errorResponse || !user) {
    return buildRedirect("/auth/login?next=%2Fdashboard", request, {
      clearNonceCookie: true,
    });
  }

  const expectedNonce = request.cookies.get(RAZORPAY_OAUTH_NONCE_COOKIE)?.value;

  const sp = request.nextUrl.searchParams;
  const parsed = oauthCallbackQuerySchema.safeParse({
    code: sp.get("code") ?? undefined,
    state: sp.get("state") ?? "",
    error: sp.get("error") ?? undefined,
    error_description: sp.get("error_description") ?? undefined,
  });

  if (!parsed.success) {
    return buildRedirect("/dashboard?razorpay_error=invalid_callback", request, {
      clearNonceCookie: true,
    });
  }

  if (parsed.data.error || !parsed.data.code) {
    return buildRedirect(
      "/dashboard?razorpay_error=authorization_denied",
      request,
      { clearNonceCookie: true },
    );
  }

  if (!expectedNonce?.trim()) {
    return buildRedirect("/dashboard?razorpay_error=oauth_failed", request, {
      clearNonceCookie: true,
    });
  }

  try {
    const admin = asPaymentAdminBridge(createSupabaseAdminClient());
    const result = await completeBusinessRazorpayOAuthCallback(
      {
        code: parsed.data.code,
        state: parsed.data.state,
        authenticatedUserId: user.id,
        expectedNonce,
      },
      admin,
    );
    const separator = result.returnTo.includes("?") ? "&" : "?";
    return buildRedirect(`${result.returnTo}${separator}razorpay=connected`, request, {
      clearNonceCookie: true,
    });
  } catch (err) {
    console.error("[payments/oauth/callback] Error:", err);
    return buildRedirect("/dashboard?razorpay_error=oauth_failed", request, {
      clearNonceCookie: true,
    });
  }
}
