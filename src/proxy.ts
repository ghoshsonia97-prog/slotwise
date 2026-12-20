import { NextResponse, type NextRequest } from "next/server";
import {
  enforceBookingPassPageRateLimit,
  extractBookingPassTokenFromPath,
  isBookingPassPath,
  isValidBookingPassToken,
} from "@/lib/bookings/pass-rate-limit";
import { applySecurityHeaders } from "@/lib/security/headers";
import { updateSupabaseSession } from "@/lib/supabase/proxy";

export async function proxy(request: NextRequest) {
  const isPassRoute = isBookingPassPath(request.nextUrl.pathname);

  if (isPassRoute) {
    const rateLimitResponse = await enforceBookingPassPageRateLimit(
      request.headers,
    );
    if (rateLimitResponse) {
      return applySecurityHeaders(rateLimitResponse, request);
    }

    const tokenSegment = extractBookingPassTokenFromPath(
      request.nextUrl.pathname,
    );
    if (tokenSegment !== null && !isValidBookingPassToken(tokenSegment)) {
      const notFoundResponse = NextResponse.rewrite(
        new URL("/_not-found", request.url),
        { status: 404 },
      );
      notFoundResponse.headers.set("Cache-Control", "private, no-store");
      return applySecurityHeaders(notFoundResponse, request);
    }
  }

  const response = await updateSupabaseSession(request);

  if (isPassRoute) {
    response.headers.set("Cache-Control", "private, no-store");
  }

  return applySecurityHeaders(response, request);
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
