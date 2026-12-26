import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const ROOT = process.cwd();

function loadTsModule(relPath, mocks = {}) {
  const absPath = path.join(ROOT, relPath);
  const source = fs.readFileSync(absPath, "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: absPath,
  }).outputText;

  const mod = { exports: {} };
  const customRequire = (spec) => {
    if (Object.prototype.hasOwnProperty.call(mocks, spec)) {
      return mocks[spec];
    }
    if (spec.startsWith("@/")) {
      const targetRel = `src/${spec.slice(2)}.ts`;
      if (Object.prototype.hasOwnProperty.call(mocks, targetRel)) {
        return mocks[targetRel];
      }
      if (fs.existsSync(path.join(ROOT, targetRel))) {
        return loadTsModule(targetRel, mocks);
      }
    }
    return nodeRequire(spec);
  };
  const fn = new Function("require", "module", "exports", transpiled);
  fn(customRequire, mod, mod.exports);
  return mod.exports;
}

class MockNextResponse {
  constructor(body, init = {}) {
    this.status = init.status ?? 200;
    this.body = body;
    this.headers = new Headers(init.headers);
  }

  async json() {
    return this.body;
  }

  static json(body, init = {}) {
    return new MockNextResponse(body, {
      status: init.status ?? 200,
      headers: init.headers,
    });
  }

  static rewrite(url, init = {}) {
    return new MockNextResponse(null, {
      status: init.status ?? 200,
      headers: init.headers,
    });
  }
}

const nextServerMock = { NextResponse: MockNextResponse };
const apiResponse = loadTsModule("src/lib/api-response.ts", {
  "next/server": nextServerMock,
});
const securityHeaders = loadTsModule("src/lib/security/headers.ts");
const passRateLimit = loadTsModule("src/lib/bookings/pass-rate-limit.ts", {
  "next/server": nextServerMock,
  "@/lib/api-response": apiResponse,
});

function loadPassRoute({ appointmentRow, rateAllowed = true, trustedIp = true }) {
  const adminDb = {
    from(table) {
      const chain = {
        select() {
          return chain;
        },
        eq() {
          return chain;
        },
        maybeSingle: async () => {
          if (table === "appointments") {
            return { data: appointmentRow, error: null };
          }
          if (table === "businesses") {
            return {
              data: {
                name: "Audit Clinic",
                slug: "audit-clinic",
                timezone: "Asia/Kolkata",
                address_line1: "100 Main St",
                city: "Bengaluru",
                state: "KA",
                phone: "9999999999",
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
      };
      return chain;
    },
  };

  return loadTsModule("src/app/api/v1/bookings/pass/[checkinToken]/route.ts", {
    "next/server": nextServerMock,
    "@/lib/api-response": apiResponse,
    "@/lib/bookings/pass-rate-limit": passRateLimit,
    "@/lib/auth/rate-limit": {
      resolveRequiredClientIp: () =>
        trustedIp
          ? { ip: "198.51.100.5", ipHash: "iphash", errorResponse: null }
          : {
              ip: null,
              ipHash: null,
              errorResponse: apiResponse.apiPrivateError("INTERNAL_ERROR", "Unavailable", 503),
            },
      enforceRateLimits: async () =>
        rateAllowed
          ? { allowed: true, response: null }
          : {
              allowed: false,
              response: apiResponse.apiPrivateError("RATE_LIMITED", "Too many requests", 429),
            },
    },
    "@/lib/supabase/admin": {
      createSupabaseAdminClient: () => adminDb,
    },
  });
}

function makePassReq(token) {
  return {
    headers: new Headers({ "x-forwarded-for": "198.51.100.5" }),
    nextUrl: new URL(`https://slotwise-staging.vercel.app/api/v1/bookings/pass/${token}`),
  };
}

test("Booking-pass API rejects invalid, empty/missing, nonexistent, and pending_payment tokens with private caching", async () => {
  // 1. Invalid format -> 400 + private, no-store via proxy
  const badRoute = loadPassRoute({ appointmentRow: null });
  const badRes = securityHeaders.applySecurityHeaders(
    await badRoute.GET(makePassReq("short-bad"), {
      params: Promise.resolve({ checkinToken: "short-bad" }),
    }),
    makePassReq("short-bad"),
    { NODE_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "https://osnbqmlbvivqtsnwtlla.supabase.co" },
  );
  assert.equal(badRes.status, 400);
  assert.equal(badRes.headers.get("cache-control"), "private, no-store");

  // 2. Missing/empty token param -> 400
  const emptyRes = await badRoute.GET(makePassReq(""), {
    params: Promise.resolve({ checkinToken: "" }),
  });
  assert.equal(emptyRes.status, 400);

  // 3. Nonexistent valid-format token -> 404
  const validFormatToken = "0".repeat(32);
  const notFoundRes = securityHeaders.applySecurityHeaders(
    await badRoute.GET(makePassReq(validFormatToken), {
      params: Promise.resolve({ checkinToken: validFormatToken }),
    }),
    makePassReq(validFormatToken),
    { NODE_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "https://osnbqmlbvivqtsnwtlla.supabase.co" },
  );
  assert.equal(notFoundRes.status, 404);
  assert.equal(notFoundRes.headers.get("cache-control"), "private, no-store");

  // 4. Unpaid pending_payment appointment hold -> 404 (must not expose unpublished hold)
  const pendingRoute = loadPassRoute({
    appointmentRow: {
      id: "apt-hold",
      business_id: "biz-1",
      booking_code: "SW-9999",
      status: "pending_payment",
      service_name_snapshot: "Consultation",
      price_snapshot: 500,
      currency_snapshot: "INR",
      start_at: "2026-12-28T10:00:00Z",
      end_at: "2026-12-28T10:30:00Z",
      customer_name: "Private Hold",
      notes: null,
      cancellation_reason: null,
    },
  });
  const pendingRes = await pendingRoute.GET(makePassReq("a".repeat(32)), {
    params: Promise.resolve({ checkinToken: "a".repeat(32) }),
  });
  assert.equal(pendingRes.status, 404);

  // 5. Rate-limited -> 429, untrusted IP -> 503
  const rlRoute = loadPassRoute({ appointmentRow: null, rateAllowed: false });
  assert.equal(
    (await rlRoute.GET(makePassReq("a".repeat(32)), { params: Promise.resolve({ checkinToken: "a".repeat(32) }) })).status,
    429,
  );
  const ipRoute = loadPassRoute({ appointmentRow: null, trustedIp: false });
  assert.equal(
    (await ipRoute.GET(makePassReq("a".repeat(32)), { params: Promise.resolve({ checkinToken: "a".repeat(32) }) })).status,
    503,
  );
});

test("Valid booking-pass response sets Cache-Control: private, no-store and omits sensitive customer/financial fields", async () => {
  const validToken = "a1b2c3d4".repeat(4);
  const okRoute = loadPassRoute({
    appointmentRow: {
      id: "apt-1",
      business_id: "biz-1",
      booking_code: "SW-1001",
      status: "confirmed",
      service_name_snapshot: "Dental Checkup",
      price_snapshot: 500,
      currency_snapshot: "INR",
      start_at: "2026-12-28T10:00:00Z",
      end_at: "2026-12-28T10:30:00Z",
      customer_name: "Audit Customer",
      customer_email: "should-never-appear@example.invalid",
      customer_id: "cust-secret-id",
      notes: null,
      cancellation_reason: null,
    },
  });

  const res = await okRoute.GET(makePassReq(validToken), {
    params: Promise.resolve({ checkinToken: validToken }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "private, no-store");

  const payload = await res.json();
  const serialized = JSON.stringify(payload);
  assert.equal(payload.data.pass.bookingCode, "SW-1001");
  assert.ok(!serialized.includes("should-never-appear@example.invalid"));
  assert.ok(!serialized.includes("cust-secret-id"));
  assert.equal("customerEmail" in payload.data.pass, false);
  assert.equal("customerPhone" in payload.data.pass, false);
  assert.equal("paymentOrders" in payload.data.pass, false);
});

test("Proxy blocks malformed /bookings tokens before SSR and /account scopes appointments strictly to authenticated customer_id", async () => {
  const proxyMod = loadTsModule("src/proxy.ts", {
    "next/server": nextServerMock,
    "@/lib/bookings/pass-rate-limit": {
      ...passRateLimit,
      enforceBookingPassPageRateLimit: async () => null,
    },
    "@/lib/security/headers": securityHeaders,
    "@/lib/supabase/proxy": {
      updateSupabaseSession: async () => new MockNextResponse("ok"),
    },
  });

  const badPassPageRes = await proxyMod.proxy({
    nextUrl: new URL("https://slotwise-staging.vercel.app/bookings/invalid-token"),
    url: "https://slotwise-staging.vercel.app/bookings/invalid-token",
    headers: new Headers({ "x-forwarded-proto": "https" }),
  });
  assert.equal(badPassPageRes.status, 404);
  assert.equal(badPassPageRes.headers.get("cache-control"), "private, no-store");

  const validPassPageRes = await proxyMod.proxy({
    nextUrl: new URL(`https://slotwise-staging.vercel.app/bookings/${"f".repeat(32)}`),
    url: `https://slotwise-staging.vercel.app/bookings/${"f".repeat(32)}`,
    headers: new Headers({ "x-forwarded-proto": "https" }),
  });
  assert.equal(validPassPageRes.status, 200);
  assert.equal(validPassPageRes.headers.get("cache-control"), "private, no-store");

  // Customer /account page enforces authentication and strict eq("customer_id", ctx.user.id) ownership filter
  const accountSrc = fs.readFileSync(path.join(ROOT, "src/app/account/page.tsx"), "utf8");
  assert.match(accountSrc, /requireAuthenticatedPage\("\/account"\)/);
  assert.match(accountSrc, /\.eq\("customer_id",\s*ctx\.user\.id\)/);
});
