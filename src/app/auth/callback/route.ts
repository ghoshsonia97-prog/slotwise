import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { sanitizeNextPath } from "@/lib/auth/redirect";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const ALLOWED_OTP_TYPES = new Set<EmailOtpType>([
  "signup",
  "invite",
  "magiclink",
  "recovery",
  "email_change",
  "email",
]);

export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const typeParam = searchParams.get("type");
  const rawNext = searchParams.get("next");

  const defaultNext =
    typeParam === "recovery" ? "/auth/reset?mode=update" : "/account";
  const nextPath = sanitizeNextPath(rawNext, defaultNext);

  const supabase = await createSupabaseServerClient();

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      const res = NextResponse.redirect(`${origin}${nextPath}`);
      res.headers.set("Cache-Control", "private, no-store");
      return res;
    }
  } else if (
    tokenHash &&
    typeParam &&
    ALLOWED_OTP_TYPES.has(typeParam as EmailOtpType)
  ) {
    const { error } = await supabase.auth.verifyOtp({
      type: typeParam as EmailOtpType,
      token_hash: tokenHash,
    });
    if (!error) {
      const res = NextResponse.redirect(`${origin}${nextPath}`);
      res.headers.set("Cache-Control", "private, no-store");
      return res;
    }
  }

  const res = NextResponse.redirect(
    `${origin}/auth/login?error=verification_failed`,
  );
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}
