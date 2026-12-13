import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isSupabaseConfigured } from "@/schemas/env";
import type { Database } from "@/types/database";

const PROTECTED_PREFIXES = ["/account", "/onboarding", "/admin", "/dashboard"];
const GUEST_ONLY_PATHS = ["/auth/login", "/auth/signup"];

function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/**
 * Refreshes Supabase Auth session cookies across requests in Next.js proxy
 * and applies optimistic route redirects for protected/guest-only pages.
 * Authoritative RBAC and RLS checks still run inside Server Components & APIs.
 */
export async function updateSupabaseSession(request: NextRequest) {
  let response = NextResponse.next({
    request,
  });

  if (!isSupabaseConfigured()) {
    return response;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const supabaseKey = (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)!;

  const supabase = createServerClient<Database>(supabaseUrl, supabaseKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({
          request,
        });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname, search } = request.nextUrl;

  if (!user && isProtectedPath(pathname)) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/auth/login";
    loginUrl.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(loginUrl);
  }

  if (user && GUEST_ONLY_PATHS.includes(pathname)) {
    const nextUrl = request.nextUrl.clone();
    nextUrl.pathname =
      user.app_metadata?.platform_role === "admin" ? "/admin" : "/account";
    nextUrl.search = "";
    return NextResponse.redirect(nextUrl);
  }

  if (
    user &&
    (pathname === "/admin" || pathname.startsWith("/admin/")) &&
    user.app_metadata?.platform_role !== "admin"
  ) {
    const accountUrl = request.nextUrl.clone();
    accountUrl.pathname = "/account";
    accountUrl.searchParams.set("error", "admin_forbidden");
    return NextResponse.redirect(accountUrl);
  }

  return response;
}
