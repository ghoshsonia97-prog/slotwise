import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const ROOT = process.cwd();

const API_RESPONSE_PATH = path.join(ROOT, "src/lib/api-response.ts");
const RATE_LIMIT_PATH = path.join(ROOT, "src/lib/auth/rate-limit.ts");
const PASS_RATE_LIMIT_PATH = path.join(
  ROOT,
  "src/lib/bookings/pass-rate-limit.ts",
);
const SECURITY_HEADERS_PATH = path.join(ROOT, "src/lib/security/headers.ts");
const PASS_PAGE_PATH = path.join(
  ROOT,
  "src/app/bookings/[checkinToken]/page.tsx",
);
const PASS_API_PATH = path.join(
  ROOT,
  "src/app/api/v1/bookings/pass/[checkinToken]/route.ts",
);
const PROXY_PATH = path.join(ROOT, "src/proxy.ts");
const NEXT_CONFIG_PATH = path.join(ROOT, "next.config.ts");

function transpileTsFile(filePath, mocks = {}) {
  const source = fs.readFileSync(filePath, "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;

  const mod = { exports: {} };
  const fn = new Function("require", "module", "exports", transpiled);
  const customRequire = (id) => {
    if (Object.prototype.hasOwnProperty.call(mocks, id)) {
      return mocks[id];
    }
    return nodeRequire(id);
  };
  fn(customRequire, mod, mod.exports);
  return mod.exports;
}

class MockNextResponse {
  constructor(body, init = {}) {
    this.status = init.status ?? 200;
    this.body = body;
    this.headers = new Headers(init.headers);
  }

  async text() {
    return typeof this.body === "string" ? this.body : JSON.stringify(this.body);
  }

  static json(body, init = {}) {
    return new MockNextResponse(body, {
      status: init.status ?? 200,
      headers: init.headers,
    });
  }
}

const nextServerMock = { NextResponse: MockNextResponse };
const apiResponse = transpileTsFile(API_RESPONSE_PATH, {
  "next/server": nextServerMock,
});
const rateLimit = transpileTsFile(RATE_LIMIT_PATH, {
  "next/server": nextServerMock,
  "@/lib/api-response": apiResponse,
  "@/lib/supabase/admin": { createSupabaseAdminClient: () => ({}) },
});
const passRateLimit = transpileTsFile(PASS_RATE_LIMIT_PATH, {
  "next/server": nextServerMock,
  "@/lib/auth/rate-limit": rateLimit,
  "@/lib/supabase/admin": { createSupabaseAdminClient: () => ({}) },
});
const securityHeaders = transpileTsFile(SECURITY_HEADERS_PATH);

test("Booking pass token validation & path matching cover valid, invalid, and missing tokens", () => {
  assert.equal(passRateLimit.isValidBookingPassToken("a".repeat(32)), true);
  assert.equal(passRateLimit.isValidBookingPassToken("0123456789abcdef".repeat(4)), true);
  assert.equal(passRateLimit.isValidBookingPassToken("a".repeat(31)), false);
  assert.equal(passRateLimit.isValidBookingPassToken("a".repeat(65)), false);
  assert.equal(passRateLimit.isValidBookingPassToken("z".repeat(32)), false);
  assert.equal(passRateLimit.isValidBookingPassToken(""), false);

  assert.equal(passRateLimit.isBookingPassPath("/bookings"), true);
  assert.equal(passRateLimit.isBookingPassPath("/bookings/"), true);
  assert.equal(passRateLimit.isBookingPassPath("/bookings/abc"), true);
  assert.equal(passRateLimit.isBookingPassPath("/api/v1/bookings"), false);
  assert.equal(passRateLimit.isBookingPassPath("/b/demo-clinic"), false);
});

test("SSR pass rate limit allows valid requests and rejects over-limit HTML requests safely without leaking tokens", async () => {
  const secretToken = "deadbeef".repeat(4);
  let calls = 0;
  const adminClient = {
    async rpc() {
      calls += 1;
      return {
        data:
          calls === 1
            ? [{ allowed: true, current_count: 1, retry_after_seconds: 0 }]
            : [{ allowed: false, current_count: 31, retry_after_seconds: 42 }],
        error: null,
      };
    },
  };

  const headers = new Headers({
    accept: "text/html,application/xhtml+xml",
    "x-vercel-forwarded-for": "198.51.100.77",
  });
  const env = { NODE_ENV: "production", VERCEL: "1" };

  const allowed = await passRateLimit.enforceBookingPassPageRateLimit(headers, {
    adminClient,
    env,
  });
  assert.equal(allowed, null);

  const rejected = await passRateLimit.enforceBookingPassPageRateLimit(
    headers,
    { adminClient, env },
  );
  assert.ok(rejected);
  assert.equal(rejected.status, 429);
  assert.equal(rejected.headers.get("retry-after"), "42");
  assert.equal(rejected.headers.get("cache-control"), "no-store");
  assert.match(rejected.headers.get("content-type") ?? "", /text\/html/);
  const html = await rejected.text();
  assert.match(html, /Too many booking pass requests/);
  assert.ok(!html.includes(secretToken));
  assert.ok(!html.toLowerCase().includes("postgres"));
});

test("SSR pass rate limit fails closed (503) in production on untrusted forwarded headers and RPC/DB failures", async () => {
  const untrustedHeaders = new Headers({
    accept: "text/html",
    "x-forwarded-for": "203.0.113.99",
  });
  const untrustedProdRes =
    await passRateLimit.enforceBookingPassPageRateLimit(untrustedHeaders, {
      adminClient: { rpc: async () => ({ data: [], error: null }) },
      env: { NODE_ENV: "production" },
    });
  assert.ok(untrustedProdRes);
  assert.equal(untrustedProdRes.status, 503);
  assert.equal(untrustedProdRes.headers.get("cache-control"), "no-store");
  const untrustedBody = await untrustedProdRes.text();
  assert.ok(!untrustedBody.includes("203.0.113.99"));
  assert.ok(!untrustedBody.toLowerCase().includes("supabase"));

  const brokenAdminClient = {
    async rpc() {
      return {
        data: null,
        error: {
          code: "57P03",
          message: "connection failed to ebxsmlcukmywxjsvjuzi",
        },
      };
    },
  };
  const rpcFailRes = await passRateLimit.enforceBookingPassPageRateLimit(
    new Headers({
      accept: "application/json",
      "x-vercel-forwarded-for": "198.51.100.88",
    }),
    {
      adminClient: brokenAdminClient,
      env: { NODE_ENV: "production", VERCEL: "1" },
    },
  );
  assert.ok(rpcFailRes);
  assert.equal(rpcFailRes.status, 503);
  assert.equal(rpcFailRes.headers.get("cache-control"), "no-store");
  const rpcFailText = JSON.stringify(rpcFailRes.body);
  assert.ok(!rpcFailText.includes("57P03"));
  assert.ok(!rpcFailText.includes("ebxsmlcukmywxjsvjuzi"));
});

test("SSR page, JSON API, proxy, and Next config wire dynamic rendering, private caching, and security headers", () => {
  const pageSrc = fs.readFileSync(PASS_PAGE_PATH, "utf8");
  const apiSrc = fs.readFileSync(PASS_API_PATH, "utf8");
  const proxySrc = fs.readFileSync(PROXY_PATH, "utf8");
  const nextConfigSrc = fs.readFileSync(NEXT_CONFIG_PATH, "utf8");

  assert.match(pageSrc, /await connection\(\)/);
  assert.match(pageSrc, /isValidBookingPassToken/);
  assert.match(pageSrc, /isPendingPaymentStatus/);

  assert.match(apiSrc, /buildBookingPassIpRule/);
  assert.match(apiSrc, /isValidBookingPassToken/);
  assert.match(apiSrc, /Cache-Control.*private, no-store/);

  assert.match(proxySrc, /enforceBookingPassPageRateLimit/);
  assert.match(proxySrc, /private, no-store/);
  assert.match(proxySrc, /applySecurityHeaders/);

  assert.match(nextConfigSrc, /getStaticSecurityHeaders/);
  assert.match(nextConfigSrc, /async headers\(\)/);

  const staticHeaders = Object.fromEntries(
    securityHeaders.getStaticSecurityHeaders().map((h) => [h.key, h.value]),
  );
  assert.equal(staticHeaders["X-Content-Type-Options"], "nosniff");
  assert.equal(
    staticHeaders["Referrer-Policy"],
    "strict-origin-when-cross-origin",
  );
  assert.equal(staticHeaders["X-Frame-Options"], "DENY");
  assert.match(staticHeaders["Permissions-Policy"], /camera=\(\)/);
  assert.match(staticHeaders["Content-Security-Policy"], /frame-ancestors 'none'/);
  assert.ok(
    !staticHeaders["Content-Security-Policy"].includes("unsafe-inline"),
    "Must not add unsafe-inline CSP workaround",
  );

  const httpRes = new MockNextResponse("ok");
  securityHeaders.applySecurityHeaders(httpRes, {
    nextUrl: new URL("http://localhost:3001/"),
    headers: new Headers(),
  });
  assert.equal(httpRes.headers.get("strict-transport-security"), null);

  const httpsRes = new MockNextResponse("ok");
  securityHeaders.applySecurityHeaders(httpsRes, {
    nextUrl: new URL("http://internal.vercel/"),
    headers: new Headers({ "x-forwarded-proto": "https" }),
  });
  assert.equal(
    httpsRes.headers.get("strict-transport-security"),
    "max-age=31536000; includeSubDomains",
  );
});
