import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const ROOT = process.cwd();

const HEADERS_PATH = path.join(ROOT, "src/lib/security/headers.ts");
const API_RESPONSE_PATH = path.join(ROOT, "src/lib/api-response.ts");
const LAYOUT_PATH = path.join(ROOT, "src/app/layout.tsx");
const NEXT_CONFIG_PATH = path.join(ROOT, "next.config.ts");
const ME_ROUTE_PATH = path.join(ROOT, "src/app/api/v1/me/route.ts");
const ADMIN_PAYMENTS_ROUTE_PATH = path.join(
  ROOT,
  "src/app/api/v1/admin/payments/route.ts",
);
const BIZ_APPOINTMENTS_ROUTE_PATH = path.join(
  ROOT,
  "src/app/api/v1/businesses/[businessId]/appointments/route.ts",
);
const GUARDS_PATH = path.join(ROOT, "src/lib/auth/guards.ts");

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

  static json(body, init = {}) {
    return new MockNextResponse(body, {
      status: init.status ?? 200,
      headers: init.headers,
    });
  }
}

const securityHeaders = transpileTsFile(HEADERS_PATH);
const apiResponse = transpileTsFile(API_RESPONSE_PATH, {
  "next/server": { NextResponse: MockNextResponse },
});

function parseCspDirectives(cspString) {
  const map = new Map();
  for (const rawPart of cspString.split(";")) {
    const trimmed = rawPart.trim();
    if (!trimmed) continue;
    const [directive, ...sources] = trimmed.split(/\s+/);
    map.set(directive, sources);
  }
  return map;
}

test("SEC-01: Report-Only CSP defines full restrictive directives and derives Supabase origin from env", () => {
  const stagingEnv = {
    NODE_ENV: "production",
    NEXT_PUBLIC_SUPABASE_URL: "https://osnbqmlbvivqtsnwtlla.supabase.co",
  };
  const csp = securityHeaders.buildReportOnlyContentSecurityPolicy({
    env: stagingEnv,
    isDevelopment: false,
  });
  const directives = parseCspDirectives(csp);

  assert.deepEqual(directives.get("default-src"), ["'self'"]);
  assert.deepEqual(directives.get("script-src"), ["'self'", "'unsafe-inline'"]);
  assert.deepEqual(directives.get("style-src"), ["'self'", "'unsafe-inline'"]);
  assert.deepEqual(directives.get("img-src"), [
    "'self'",
    "data:",
    "blob:",
    "https://osnbqmlbvivqtsnwtlla.supabase.co",
  ]);
  assert.deepEqual(directives.get("font-src"), ["'self'", "data:"]);
  assert.deepEqual(directives.get("connect-src"), [
    "'self'",
    "https://osnbqmlbvivqtsnwtlla.supabase.co",
  ]);
  assert.deepEqual(directives.get("frame-src"), ["'none'"]);
  assert.deepEqual(directives.get("worker-src"), ["'self'", "blob:"]);
  assert.deepEqual(directives.get("media-src"), ["'none'"]);
  assert.deepEqual(directives.get("manifest-src"), ["'self'"]);
  assert.deepEqual(directives.get("object-src"), ["'none'"]);
  assert.deepEqual(directives.get("base-uri"), ["'self'"]);
  assert.deepEqual(directives.get("form-action"), ["'self'"]);
  assert.deepEqual(directives.get("frame-ancestors"), ["'none'"]);

  // Report-Only CSP must not include upgrade-insecure-requests (invalid in Report-Only)
  assert.equal(directives.has("upgrade-insecure-requests"), false);

  // Must not contain wildcards, eval in production/staging, or disabled Razorpay/Resend origins
  assert.ok(!csp.includes("*"));
  assert.ok(!csp.includes("'unsafe-eval'"));
  assert.ok(!csp.includes("checkout.razorpay.com"));
  assert.ok(!csp.includes("api.razorpay.com"));
  assert.ok(!csp.includes("auth.razorpay.com"));
  assert.ok(!csp.includes("api.resend.com"));
  assert.ok(!csp.includes("ebxsmlcukmywxjsvjuzi"));

  // Invalid Supabase URLs are safely rejected without corrupting CSP
  assert.equal(
    securityHeaders.resolveSupabaseOrigin({
      NEXT_PUBLIC_SUPABASE_URL: "ftp://invalid.example",
    }),
    null,
  );
  assert.equal(
    securityHeaders.resolveSupabaseOrigin({
      NEXT_PUBLIC_SUPABASE_URL: "not-a-valid-url",
    }),
    null,
  );
});

test("SEC-01: THEME_INIT_SCRIPT SHA-256 digest matches recorded constant and Next config keeps cacheComponents", () => {
  const layoutSrc = fs.readFileSync(LAYOUT_PATH, "utf8");
  const match = layoutSrc.match(/const THEME_INIT_SCRIPT = `([\s\S]*?)`;/);
  assert.ok(match, "THEME_INIT_SCRIPT must remain present in RootLayout");

  const actualSha256 = `'sha256-${crypto
    .createHash("sha256")
    .update(match[1])
    .digest("base64")}'`;
  assert.equal(actualSha256, securityHeaders.THEME_INIT_SCRIPT_SHA256);

  const nextConfigSrc = fs.readFileSync(NEXT_CONFIG_PATH, "utf8");
  assert.match(nextConfigSrc, /cacheComponents:\s*true/);
  assert.match(nextConfigSrc, /partialPrefetching:\s*true/);
});

test("SEC-04: Static headers include COOP/CORP without COEP require-corp and emit Report-Only CSP", () => {
  const headerMap = Object.fromEntries(
    securityHeaders
      .getStaticSecurityHeaders({
        NODE_ENV: "production",
        NEXT_PUBLIC_SUPABASE_URL: "https://osnbqmlbvivqtsnwtlla.supabase.co",
      })
      .map((entry) => [entry.key, entry.value]),
  );

  assert.equal(
    headerMap["Cross-Origin-Opener-Policy"],
    "same-origin-allow-popups",
  );
  assert.equal(headerMap["Cross-Origin-Resource-Policy"], "same-origin");
  assert.equal(headerMap["Cross-Origin-Embedder-Policy"], undefined);
  assert.equal(headerMap["X-Content-Type-Options"], "nosniff");
  assert.equal(headerMap["X-Frame-Options"], "DENY");
  assert.equal(
    headerMap["Referrer-Policy"],
    "strict-origin-when-cross-origin",
  );
  assert.equal(
    headerMap["Content-Security-Policy"],
    securityHeaders.BASE_CONTENT_SECURITY_POLICY,
  );
  assert.match(
    headerMap["Content-Security-Policy-Report-Only"],
    /connect-src 'self' https:\/\/osnbqmlbvivqtsnwtlla\.supabase\.co/,
  );
});

test("SEC-02 & SEC-06: Sensitive APIs and pages enforce private, no-store and strip Access-Control-Allow-Origin while preserving public endpoints", () => {
  const sensitivePaths = [
    "/account",
    "/dashboard",
    "/dashboard/abc",
    "/admin",
    "/onboarding",
    "/bookings/deadbeef",
    "/auth/callback",
    "/auth/reset",
    "/invites/accept",
    "/api/v1/me",
    "/api/v1/admin/payments",
    "/api/v1/admin/overview",
    "/api/v1/businesses/11111111-1111-4111-8111-111111111111/appointments",
    "/api/v1/businesses/11111111-1111-4111-8111-111111111111/payments",
    "/api/v1/bookings",
    "/api/v1/bookings/pass/abcd",
    "/api/v1/payments/checkout",
    "/api/v1/invites/accept",
    "/api/cron/reminders",
  ];
  for (const p of sensitivePaths) {
    assert.equal(
      securityHeaders.isSensitiveNoStorePath(p),
      true,
      `Expected ${p} to require private, no-store`,
    );
  }

  const publicPaths = [
    "/",
    "/b/sample-clinic",
    "/auth/login",
    "/auth/signup",
    "/pricing",
    "/api/health",
    "/api/v1/plans",
    "/api/v1/businesses/sample-clinic/availability",
    "/api/v1/businesses/11111111-1111-4111-8111-111111111111/availability",
  ];
  for (const p of publicPaths) {
    assert.equal(
      securityHeaders.isSensitiveNoStorePath(p),
      false,
      `Expected ${p} not to force private, no-store`,
    );
  }

  // Sensitive request without Cache-Control gets private, no-store and strips wildcard ACAO
  const sensitiveRes = new MockNextResponse("ok", {
    headers: { "Access-Control-Allow-Origin": "*" },
  });
  securityHeaders.applySecurityHeaders(
    sensitiveRes,
    {
      nextUrl: new URL("https://slotwise-staging.vercel.app/api/v1/me"),
      headers: new Headers(),
    },
    {
      NODE_ENV: "production",
      NEXT_PUBLIC_SUPABASE_URL: "https://osnbqmlbvivqtsnwtlla.supabase.co",
    },
  );
  assert.equal(sensitiveRes.headers.get("cache-control"), "private, no-store");
  assert.equal(sensitiveRes.headers.get("access-control-allow-origin"), null);
  assert.equal(
    sensitiveRes.headers.get("cross-origin-opener-policy"),
    "same-origin-allow-popups",
  );
  assert.equal(
    sensitiveRes.headers.get("cross-origin-resource-policy"),
    "same-origin",
  );

  // Auth callback redirect response also receives private, no-store
  const callbackRedirectRes = new MockNextResponse(null, {
    status: 307,
    headers: { Location: "/auth/login?error=verification_failed" },
  });
  securityHeaders.applySecurityHeaders(
    callbackRedirectRes,
    {
      nextUrl: new URL(
        "https://slotwise-staging.vercel.app/auth/callback?code=abc",
      ),
      headers: new Headers(),
    },
    {
      NODE_ENV: "production",
      NEXT_PUBLIC_SUPABASE_URL: "https://osnbqmlbvivqtsnwtlla.supabase.co",
    },
  );
  assert.equal(
    callbackRedirectRes.headers.get("cache-control"),
    "private, no-store",
  );
  assert.equal(
    callbackRedirectRes.headers.get("access-control-allow-origin"),
    null,
  );

  // Public availability endpoint keeps absence of forced Cache-Control override
  const availabilityRes = new MockNextResponse("ok");
  securityHeaders.applySecurityHeaders(
    availabilityRes,
    {
      nextUrl: new URL(
        "https://slotwise-staging.vercel.app/api/v1/businesses/sample/availability",
      ),
      headers: new Headers(),
    },
    {
      NODE_ENV: "production",
      NEXT_PUBLIC_SUPABASE_URL: "https://osnbqmlbvivqtsnwtlla.supabase.co",
    },
  );
  assert.equal(availabilityRes.headers.get("cache-control"), null);

  // apiPrivateSuccess and apiPrivateError emit private, no-store directly
  const okPrivate = apiResponse.apiPrivateSuccess({ ok: true });
  assert.equal(okPrivate.headers.get("cache-control"), "private, no-store");
  const errPrivate = apiResponse.apiPrivateError("UNAUTHORIZED", "Nope", 401);
  assert.equal(errPrivate.headers.get("cache-control"), "private, no-store");

  for (const filePath of [
    ME_ROUTE_PATH,
    ADMIN_PAYMENTS_ROUTE_PATH,
    BIZ_APPOINTMENTS_ROUTE_PATH,
  ]) {
    const src = fs.readFileSync(filePath, "utf8");
    assert.match(src, /apiPrivateSuccess/);
    assert.match(src, /apiPrivateError/);
  }
  assert.match(fs.readFileSync(GUARDS_PATH, "utf8"), /apiPrivateError/);

  // No Access-Control-Allow-Origin wildcard anywhere in repo config/source
  const vercelJson = fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8");
  assert.ok(!vercelJson.includes("Access-Control-Allow-Origin"));
});

test("Environment isolation: local config targets staging only and keeps payment flags disabled", () => {
  const envLocalPath = path.join(ROOT, ".env.local");
  if (!fs.existsSync(envLocalPath)) {
    return;
  }
  const envRaw = fs.readFileSync(envLocalPath, "utf8");
  assert.ok(envRaw.includes("osnbqmlbvivqtsnwtlla"));
  assert.ok(!envRaw.includes("ebxsmlcukmywxjsvjuzi"));
  assert.match(envRaw, /^RAZORPAY_PAYMENTS_ENABLED=false$/m);
  assert.match(envRaw, /^SUBSCRIPTION_BILLING_ENABLED=false$/m);
});
