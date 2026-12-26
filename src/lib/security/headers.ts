import type { NextRequest, NextResponse } from "next/server";

export const BASE_CONTENT_SECURITY_POLICY =
  "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'";

/**
 * SHA-256 digest of THEME_INIT_SCRIPT in src/app/layout.tsx.
 * Recorded for future strict-nonce/hash enforcement; cannot be mixed with
 * 'unsafe-inline' because CSP Level 2+ ignores 'unsafe-inline' when a hash is present.
 */
export const THEME_INIT_SCRIPT_SHA256 =
  "'sha256-0DuN536AV9I+2Q0AZyP7CT1O5vH7vJTlGcCjn8VZCd0='";

export const PRIVATE_NO_STORE_CACHE_CONTROL = "private, no-store";

export interface SecurityHeaderEntry {
  key: string;
  value: string;
}

export function resolveSupabaseOrigin(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const raw = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (!raw) {
    return null;
  }

  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Builds the Phase 2B Report-Only CSP covering all fetch directives while
 * preserving Next.js App Router cacheComponents & partialPrefetching (PPR).
 *
 * Transitional allowances:
 * - script-src uses 'self' 'unsafe-inline' because cacheComponents/PPR emits
 *   per-route inline Flight bootstrap scripts (self.__next_f.push). Switching to
 *   nonces in RootLayout would force dynamic SSR across all pages.
 * - style-src uses 'self' 'unsafe-inline' for Tailwind/tw-animate-css, Radix UI,
 *   Recharts, and dynamic brand color CSS custom properties on storefronts.
 * - Razorpay origins remain excluded while RAZORPAY_PAYMENTS_ENABLED=false.
 * - upgrade-insecure-requests is omitted here (disallowed in Report-Only CSP)
 *   and must only be included when promoting to an enforcing HTTPS policy.
 */
export function buildReportOnlyContentSecurityPolicy(options?: {
  env?: NodeJS.ProcessEnv;
  isDevelopment?: boolean;
}): string {
  const env = options?.env ?? process.env;
  const isDevelopment =
    options?.isDevelopment ?? env.NODE_ENV === "development";
  const supabaseOrigin = resolveSupabaseOrigin(env);

  const scriptSources = ["'self'", "'unsafe-inline'"];
  if (isDevelopment) {
    scriptSources.push("'unsafe-eval'");
  }

  const imgSources = ["'self'", "data:", "blob:"];
  const connectSources = ["'self'"];
  if (supabaseOrigin) {
    imgSources.push(supabaseOrigin);
    connectSources.push(supabaseOrigin);
  }

  return [
    "default-src 'self'",
    `script-src ${scriptSources.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${imgSources.join(" ")}`,
    "font-src 'self' data:",
    `connect-src ${connectSources.join(" ")}`,
    "frame-src 'none'",
    "worker-src 'self' blob:",
    "media-src 'none'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function buildStaticSecurityHeaders(
  env: NodeJS.ProcessEnv = process.env,
): SecurityHeaderEntry[] {
  return [
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "X-Frame-Options", value: "DENY" },
    {
      key: "Permissions-Policy",
      value:
        "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
    },
    {
      key: "Cross-Origin-Opener-Policy",
      value: "same-origin-allow-popups",
    },
    {
      key: "Cross-Origin-Resource-Policy",
      value: "same-origin",
    },
    {
      key: "Content-Security-Policy",
      value: BASE_CONTENT_SECURITY_POLICY,
    },
    {
      key: "Content-Security-Policy-Report-Only",
      value: buildReportOnlyContentSecurityPolicy({ env }),
    },
  ];
}

export const STATIC_SECURITY_HEADERS: readonly SecurityHeaderEntry[] =
  buildStaticSecurityHeaders();

export function getStaticSecurityHeaders(
  env: NodeJS.ProcessEnv = process.env,
): SecurityHeaderEntry[] {
  return buildStaticSecurityHeaders(env);
}

const SENSITIVE_NO_STORE_PREFIXES = [
  "/account",
  "/dashboard",
  "/admin",
  "/onboarding",
  "/bookings",
  "/auth/callback",
  "/auth/reset",
  "/invites/accept",
  "/api/v1/me",
  "/api/v1/admin",
  "/api/v1/invites",
  "/api/v1/bookings",
  "/api/v1/payments",
  "/api/v1/auth",
  "/api/v1/webhooks",
  "/api/cron",
] as const;

function matchesPathPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function isSensitiveNoStorePath(pathname: string): boolean {
  if (
    SENSITIVE_NO_STORE_PREFIXES.some((prefix) =>
      matchesPathPrefix(pathname, prefix),
    )
  ) {
    return true;
  }

  if (matchesPathPrefix(pathname, "/api/v1/businesses")) {
    // Public storefront slot lookup must remain free of forced private caching.
    if (/^\/api\/v1\/businesses\/[^/]+\/availability\/?$/.test(pathname)) {
      return false;
    }
    return true;
  }

  return false;
}

export function isHttpsRequest(
  request: Pick<NextRequest, "nextUrl" | "headers">,
): boolean {
  if (request.nextUrl.protocol === "https:") {
    return true;
  }
  const forwardedProto = request.headers.get("x-forwarded-proto");
  if (!forwardedProto) {
    return false;
  }
  const firstProto = forwardedProto.split(",")[0]?.trim().toLowerCase();
  return firstProto === "https";
}

export function applySecurityHeaders(
  response: NextResponse,
  request?: Pick<NextRequest, "nextUrl" | "headers">,
  env: NodeJS.ProcessEnv = process.env,
): NextResponse {
  for (const { key, value } of buildStaticSecurityHeaders(env)) {
    if (!response.headers.has(key)) {
      response.headers.set(key, value);
    }
  }

  if (request && isSensitiveNoStorePath(request.nextUrl.pathname)) {
    if (!response.headers.has("Cache-Control")) {
      response.headers.set("Cache-Control", PRIVATE_NO_STORE_CACHE_CONTROL);
    }
    response.headers.delete("Access-Control-Allow-Origin");
  }

  if (request && isHttpsRequest(request)) {
    response.headers.set(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  }

  return response;
}
