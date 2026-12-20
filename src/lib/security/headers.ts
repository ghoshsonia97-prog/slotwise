import type { NextRequest, NextResponse } from "next/server";

export const BASE_CONTENT_SECURITY_POLICY =
  "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'";

export interface SecurityHeaderEntry {
  key: string;
  value: string;
}

export const STATIC_SECURITY_HEADERS: readonly SecurityHeaderEntry[] = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Permissions-Policy",
    value:
      "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
  },
  {
    key: "Content-Security-Policy",
    value: BASE_CONTENT_SECURITY_POLICY,
  },
] as const;

export function getStaticSecurityHeaders(): SecurityHeaderEntry[] {
  return STATIC_SECURITY_HEADERS.map((header) => ({ ...header }));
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
): NextResponse {
  for (const { key, value } of STATIC_SECURITY_HEADERS) {
    if (!response.headers.has(key)) {
      response.headers.set(key, value);
    }
  }

  if (request && isHttpsRequest(request)) {
    response.headers.set(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  }

  return response;
}
