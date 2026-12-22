import { NextResponse, connection, type NextRequest } from "next/server";
import { requireApiUser } from "@/lib/auth/guards";
import {
  asPaymentAdminBridge,
  completeBusinessRazorpayOAuthCallback,
} from "@/lib/payments/oauth-service";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { oauthCallbackQuerySchema } from "@/schemas/payment";
import { getPublicEnv } from "@/schemas/env";
import { isRazorpayPaymentsEnabled } from "@/schemas/server-env";

function buildRedirect(path: string): NextResponse {
  const { NEXT_PUBLIC_APP_URL } = getPublicEnv();
  const base = NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  const safePath =
    path.startsWith("/") && !path.startsWith("//") ? path : "/dashboard";
  return NextResponse.redirect(`${base}${safePath}`, 302);
}

export async function GET(request: NextRequest) {
  await connection();
  if (!isRazorpayPaymentsEnabled()) {
    return buildRedirect("/dashboard?razorpay_error=payments_disabled");
  }

  const { user, errorResponse } = await requireApiUser();
  if (errorResponse || !user) {
    return buildRedirect("/auth/login?next=%2Fdashboard");
  }

  const sp = request.nextUrl.searchParams;
  const parsed = oauthCallbackQuerySchema.safeParse({
    code: sp.get("code") ?? undefined,
    state: sp.get("state") ?? "",
    error: sp.get("error") ?? undefined,
    error_description: sp.get("error_description") ?? undefined,
  });

  if (!parsed.success) {
    return buildRedirect("/dashboard?razorpay_error=invalid_callback");
  }

  if (parsed.data.error || !parsed.data.code) {
    return buildRedirect("/dashboard?razorpay_error=authorization_denied");
  }

  try {
    const admin = asPaymentAdminBridge(createSupabaseAdminClient());
    const result = await completeBusinessRazorpayOAuthCallback(
      {
        code: parsed.data.code,
        state: parsed.data.state,
        authenticatedUserId: user.id,
      },
      admin,
    );
    const separator = result.returnTo.includes("?") ? "&" : "?";
    return buildRedirect(`${result.returnTo}${separator}razorpay=connected`);
  } catch (err) {
    console.error("[payments/oauth/callback] Error:", err);
    return buildRedirect("/dashboard?razorpay_error=oauth_failed");
  }
}
