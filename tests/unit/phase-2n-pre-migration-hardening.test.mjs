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
    this._cookies = new Map();
    this.cookies = {
      set: (cookieObj) => {
        this._cookies.set(cookieObj.name, cookieObj);
      },
      get: (name) => this._cookies.get(name),
    };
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
}

function makeNextRequest({
  url = "https://slotwise-staging.vercel.app/api/v1/payments/cancel",
  body = {},
  cookieMap = {},
  headers = { "x-real-ip": "203.0.113.20" },
} = {}) {
  const parsedUrl = new URL(url);
  return {
    nextUrl: parsedUrl,
    url,
    headers: new Headers(headers),
    cookies: {
      get: (name) =>
        Object.prototype.hasOwnProperty.call(cookieMap, name)
          ? { name, value: cookieMap[name] }
          : undefined,
    },
    async json() {
      return body;
    },
  };
}

function setupTestEnv() {
  const prev = { ...process.env };
  process.env.NODE_ENV = "production";
  process.env.VERCEL = "1";
  process.env.NEXT_PUBLIC_APP_URL = "https://slotwise-staging.vercel.app";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://osnbqmlbvivqtsnwtlla.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.RAZORPAY_PAYMENTS_ENABLED = "true";
  process.env.RAZORPAY_PARTNER_CLIENT_ID = "rzp_client_test";
  process.env.RAZORPAY_PARTNER_CLIENT_SECRET = "rzp_secret_test";
  process.env.RAZORPAY_OAUTH_REDIRECT_URI =
    "https://slotwise-staging.vercel.app/api/v1/payments/oauth/callback";
  process.env.RAZORPAY_OAUTH_STATE_SECRET =
    "test-oauth-state-secret-key-minimum-32-chars";
  process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_test_secret";
  process.env.RAZORPAY_TOKEN_ENCRYPTION_KEY = "b".repeat(64);
  return prev;
}

const BIZ_A = "11111111-1111-4111-8111-111111111111";
const SVC_A = "33333333-3333-4333-8333-333333333333";
const APT_GUEST = "44444444-4444-4444-8444-444444444444";
const APT_CUST = "55555555-5555-4555-8555-555555555555";
const PO_GUEST = "77777777-7777-4777-8777-777777777777";
const PO_CUST = "88888888-8888-4888-8888-888888888888";
const PA_A = "99999999-9999-4999-8999-999999999999";
const CUST_A = "aaaa1111-1111-4111-8111-111111111111";

test("Phase 2N Task 2: capability expiry is strictly bounded by payment_expires_at and rejects invalid/expired timestamps", () => {
  const prev = setupTestEnv();
  try {
    const cryptoMod = loadTsModule("src/lib/payments/crypto.ts");
    const secret = process.env.RAZORPAY_OAUTH_STATE_SECRET;
    const nowMs = 1_800_000_000_000;

    // 1. Short hold lifetime (15s remaining) never gets stretched to 60s
    const shortExpiryIso = new Date(nowMs + 15_000).toISOString();
    const shortCap = cryptoMod.createSignedGuestCancelCapability(
      {
        businessId: BIZ_A,
        appointmentId: APT_GUEST,
        paymentOrderId: PO_GUEST,
        providerOrderId: "order_short_1",
        expiresAtIso: shortExpiryIso,
        nowMs,
      },
      secret,
    );
    assert.equal(shortCap.payload.exp, nowMs + 15_000);
    assert.equal(shortCap.expiresAt, shortExpiryIso);
    assert.equal(shortCap.maxAgeSeconds, 15);

    // 2. Near-expiry sub-second hold (500ms) caps exp exactly at payment_expires_at
    const subSecExpiryIso = new Date(nowMs + 500).toISOString();
    const subSecCap = cryptoMod.createSignedGuestCancelCapability(
      {
        businessId: BIZ_A,
        appointmentId: APT_GUEST,
        paymentOrderId: PO_GUEST,
        providerOrderId: "order_subsec_1",
        expiresAtIso: subSecExpiryIso,
        nowMs,
      },
      secret,
    );
    assert.equal(subSecCap.payload.exp, nowMs + 500);
    assert.throws(
      () =>
        cryptoMod.verifySignedGuestCancelCapability(subSecCap.token, secret, {
          nowMs: nowMs + 501,
        }),
      /GUEST_CANCEL_EXPIRED/,
    );

    // 3. Rejects missing, malformed, zero, negative, and already-expired hold timestamps
    for (const badExpiry of [
      null,
      undefined,
      "",
      "not-a-timestamp",
      new Date(0).toISOString(),
      new Date(-60_000).toISOString(),
      new Date(nowMs).toISOString(),
      new Date(nowMs - 1000).toISOString(),
    ]) {
      assert.throws(() =>
        cryptoMod.createSignedGuestCancelCapability(
          {
            businessId: BIZ_A,
            appointmentId: APT_GUEST,
            paymentOrderId: PO_GUEST,
            providerOrderId: "order_bad_1",
            expiresAtIso: badExpiry,
            nowMs,
          },
          secret,
        ),
      );
    }
  } finally {
    process.env = prev;
  }
});

test("Phase 2N Task 1: missing Draft 1 RPCs fail closed with no check_rate_limit fallback while preserving customer cancel", async () => {
  const prev = setupTestEnv();
  const capturedLogs = [];
  const origConsoleError = console.error;
  console.error = (...args) => {
    capturedLogs.push(args.map(String).join(" "));
  };

  try {
    const cryptoMod = loadTsModule("src/lib/payments/crypto.ts");
    const encAccess = cryptoMod.encryptSecretToken(
      "rzp_access_test",
      process.env.RAZORPAY_TOKEN_ENCRYPTION_KEY,
      BIZ_A,
    );

    for (const missingErrCode of ["42883", "PGRST202"]) {
      let currentUser = null;
      let rateLimitCancelBucketCalled = false;
      let releaseUnpaidCalled = false;
      const futureHoldIso = new Date(Date.now() + 25_000).toISOString();

      const mockAdmin = {
        from(table) {
          const filters = {};
          const chain = {
            select(cols) {
              chain._cols = cols;
              return chain;
            },
            eq(col, val) {
              filters[col] = val;
              return chain;
            },
            async maybeSingle() {
              if (table === "business_payment_accounts") {
                return {
                  data: {
                    id: PA_A,
                    business_id: BIZ_A,
                    connection_status: "connected",
                    public_token: "rzp_test_pub",
                    access_token_encrypted: encAccess,
                    token_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
                  },
                  error: null,
                };
              }
              if (table === "payment_orders") {
                if (String(chain._cols || "").includes("guest_cancel_token_hash")) {
                  return {
                    data: null,
                    error: {
                      code: "42703",
                      message: "column guest_cancel_token_hash does not exist",
                    },
                  };
                }
                if (filters.appointment_id === APT_CUST) {
                  return {
                    data: {
                      id: PO_CUST,
                      business_id: BIZ_A,
                      appointment_id: APT_CUST,
                      provider_order_id: "order_cust_1",
                      status: "created",
                    },
                    error: null,
                  };
                }
                return {
                  data: {
                    id: PO_GUEST,
                    business_id: BIZ_A,
                    appointment_id: APT_GUEST,
                    provider_order_id: "order_guest_1",
                    status: "created",
                  },
                  error: null,
                };
              }
              if (table === "appointments") {
                return {
                  data:
                    filters.id === APT_CUST
                      ? {
                          id: APT_CUST,
                          business_id: BIZ_A,
                          customer_id: CUST_A,
                          status: "pending_payment",
                        }
                      : {
                          id: APT_GUEST,
                          business_id: BIZ_A,
                          customer_id: null,
                          status: "pending_payment",
                        },
                  error: null,
                };
              }
              return { data: null, error: null };
            },
          };
          return chain;
        },
        async rpc(fn, args) {
          if (fn === "check_rate_limit") {
            if (String(args.p_bucket_key).startsWith("rzp_gcancel_used:")) {
              rateLimitCancelBucketCalled = true;
            }
            return { data: [{ allowed: true }], error: null };
          }
          if (fn === "reserve_appointment_for_payment") {
            return {
              data: [
                {
                  reservation_outcome: "reused_order",
                  appointment_id: APT_GUEST,
                  payment_order_id: PO_GUEST,
                  payment_account_id: PA_A,
                  provider_order_id: "order_guest_1",
                  order_status: "created",
                  booking_code: "SW-SHORT1",
                  expected_amount_subunits: 50000,
                  currency: "INR",
                  payment_expires_at: futureHoldIso,
                },
              ],
              error: null,
            };
          }
          if (
            fn === "set_payment_order_cancel_token_hash" ||
            fn === "consume_guest_cancel_and_release"
          ) {
            return {
              data: null,
              error: { code: missingErrCode, message: `RPC ${fn} missing` },
            };
          }
          if (fn === "release_unpaid_appointment") {
            releaseUnpaidCalled = true;
            return { data: true, error: null };
          }
          return { data: null, error: null };
        },
      };

      const mockSsr = {
        auth: {
          async getUser() {
            return { data: { user: currentUser }, error: null };
          },
        },
        from() {
          return {
            select() {
              return this;
            },
            eq() {
              return this;
            },
            async maybeSingle() {
              return {
                data: { id: BIZ_A, require_account_for_booking: false },
                error: null,
              };
            },
          };
        },
      };

      const mocks = {
        "next/server": { NextResponse: MockNextResponse },
        "src/lib/supabase/admin.ts": {
          createSupabaseAdminClient: () => mockAdmin,
        },
        "src/lib/supabase/server.ts": {
          createSupabaseServerClient: async () => mockSsr,
        },
      };

      const checkoutRoute = loadTsModule(
        "src/app/api/v1/payments/checkout/route.ts",
        mocks,
      );
      const cancelRoute = loadTsModule(
        "src/app/api/v1/payments/cancel/route.ts",
        mocks,
      );

      // Missing setter RPC fails closed on guest checkout (503, no cookie, no raw SQL/RPC name leaked)
      const coRes = await checkoutRoute.POST(
        makeNextRequest({
          url: "https://slotwise-staging.vercel.app/api/v1/payments/checkout",
          body: {
            businessId: BIZ_A,
            serviceId: SVC_A,
            staffId: null,
            startAt: new Date(Date.now() + 86_400_000).toISOString(),
            customerName: "Guest Tester",
            customerEmail: "guest@slotwise.invalid",
            customerPhone: "+91 9876543210",
            notes: null,
            idempotencyKey: "idem_missing_rpc_1",
          },
        }),
      );
      assert.equal(coRes.status, 503);
      assert.equal(coRes.headers.get("cache-control"), "private, no-store");
      assert.equal(coRes.cookies.get("slotwise_rzp_guest_cancel"), undefined);
      const coJson = await coRes.json();
      assert.doesNotMatch(
        JSON.stringify(coJson),
        /set_payment_order_cancel_token_hash|42883|PGRST202/i,
      );

      // Missing consume RPC / column fails closed on guest cancel without fallback
      const validCap = cryptoMod.createSignedGuestCancelCapability(
        {
          businessId: BIZ_A,
          appointmentId: APT_GUEST,
          paymentOrderId: PO_GUEST,
          providerOrderId: "order_guest_1",
          expiresAtIso: futureHoldIso,
        },
        process.env.RAZORPAY_OAUTH_STATE_SECRET,
      );
      const cnRes = await cancelRoute.POST(
        makeNextRequest({
          body: { appointmentId: APT_GUEST, providerOrderId: "order_guest_1" },
          cookieMap: { slotwise_rzp_guest_cancel: validCap.token },
        }),
      );
      assert.equal(cnRes.status, 503);
      assert.equal(cnRes.headers.get("cache-control"), "private, no-store");
      assert.equal(rateLimitCancelBucketCalled, false);
      assert.equal(releaseUnpaidCalled, false);
      const cnJson = await cnRes.json();
      assert.doesNotMatch(
        JSON.stringify(cnJson),
        /consume_guest_cancel_and_release|guest_cancel_token_hash|42883|PGRST202|42703/i,
      );

      // Authenticated customer cancel STILL works cleanly before Draft 1 migration!
      currentUser = { id: CUST_A };
      const custRes = await cancelRoute.POST(
        makeNextRequest({
          body: { appointmentId: APT_CUST, providerOrderId: "order_cust_1" },
        }),
      );
      assert.equal(custRes.status, 200);
      assert.equal(releaseUnpaidCalled, true);
      assert.equal((await custRes.json()).data.released, true);
    }

    // No raw token or SHA-256 hash or RPC names appeared in logs
    const joinedLogs = capturedLogs.join("\n");
    assert.doesNotMatch(
      joinedLogs,
      /set_payment_order_cancel_token_hash|consume_guest_cancel_and_release/,
    );
  } finally {
    console.error = origConsoleError;
    process.env = prev;
  }
});

test("Phase 2N security: post-capture cancellation, expired cookie at route, and near-expiry reused order", async () => {
  const prev = setupTestEnv();
  const capturedLogs = [];
  const origConsoleError = console.error;
  console.error = (...args) => {
    capturedLogs.push(args.map(String).join(" "));
  };

  try {
    const cryptoMod = loadTsModule("src/lib/payments/crypto.ts");
    const nearExpiryIso = new Date(Date.now() + 8_000).toISOString();
    const validNearCap = cryptoMod.createSignedGuestCancelCapability(
      {
        businessId: BIZ_A,
        appointmentId: APT_GUEST,
        paymentOrderId: PO_GUEST,
        providerOrderId: "order_guest_1",
        expiresAtIso: nearExpiryIso,
      },
      process.env.RAZORPAY_OAUTH_STATE_SECRET,
    );

    const expiredCap = cryptoMod.createSignedGuestCancelCapability(
      {
        businessId: BIZ_A,
        appointmentId: APT_GUEST,
        paymentOrderId: PO_GUEST,
        providerOrderId: "order_guest_1",
        expiresAtIso: new Date(Date.now() + 5_000).toISOString(),
        nowMs: Date.now() - 10_000,
      },
      process.env.RAZORPAY_OAUTH_STATE_SECRET,
    );

    let dbOrderStatus = "captured";
    let dbUsedAt = null;

    const mockAdmin = {
      from(table) {
        const chain = {
          select() {
            return chain;
          },
          eq() {
            return chain;
          },
          async maybeSingle() {
            if (table === "payment_orders") {
              return {
                data: {
                  id: PO_GUEST,
                  business_id: BIZ_A,
                  appointment_id: APT_GUEST,
                  provider_order_id: "order_guest_1",
                  status: dbOrderStatus,
                  guest_cancel_token_hash: validNearCap.tokenHash,
                  guest_cancel_token_expires_at: nearExpiryIso,
                  guest_cancel_token_used_at: dbUsedAt,
                },
                error: null,
              };
            }
            if (table === "appointments") {
              return {
                data: {
                  id: APT_GUEST,
                  business_id: BIZ_A,
                  customer_id: null,
                  status: "confirmed",
                },
                error: null,
              };
            }
            return { data: null, error: null };
          },
        };
        return chain;
      },
      async rpc(fn, args) {
        if (fn === "check_rate_limit") {
          return { data: [{ allowed: true }], error: null };
        }
        if (fn === "consume_guest_cancel_and_release") {
          assert.equal(args.p_token_hash, validNearCap.tokenHash);
          dbUsedAt = new Date().toISOString();
          return {
            data: [
              { authorized: true, released: false, reason: "not_releasable" },
            ],
            error: null,
          };
        }
        return { data: null, error: null };
      },
    };

    const mocks = {
      "next/server": { NextResponse: MockNextResponse },
      "src/lib/supabase/admin.ts": { createSupabaseAdminClient: () => mockAdmin },
      "src/lib/supabase/server.ts": {
        createSupabaseServerClient: async () => ({
          auth: { async getUser() { return { data: { user: null }, error: null }; } },
        }),
      },
    };

    const cancelRoute = loadTsModule(
      "src/app/api/v1/payments/cancel/route.ts",
      mocks,
    );

    // 1. Expired cookie rejected at route with 403 and cookie cleared
    const expRes = await cancelRoute.POST(
      makeNextRequest({
        body: { appointmentId: APT_GUEST, providerOrderId: "order_guest_1" },
        cookieMap: { slotwise_rzp_guest_cancel: expiredCap.token },
      }),
    );
    assert.equal(expRes.status, 403);
    assert.equal(expRes.cookies.get("slotwise_rzp_guest_cancel").maxAge, 0);

    // 2. Captured payment order cannot be released (released: false) and burns capability
    const capRes = await cancelRoute.POST(
      makeNextRequest({
        body: { appointmentId: APT_GUEST, providerOrderId: "order_guest_1" },
        cookieMap: { slotwise_rzp_guest_cancel: validNearCap.token },
      }),
    );
    assert.equal(capRes.status, 200);
    assert.equal((await capRes.json()).data.released, false);

    // 3. Replaying after post-capture attempt -> 403
    const replayAfterCapture = await cancelRoute.POST(
      makeNextRequest({
        body: { appointmentId: APT_GUEST, providerOrderId: "order_guest_1" },
        cookieMap: { slotwise_rzp_guest_cancel: validNearCap.token },
      }),
    );
    assert.equal(replayAfterCapture.status, 403);

    // Logs never contain raw token or hash
    const allLogs = capturedLogs.join("\n");
    assert.equal(allLogs.includes(validNearCap.token), false);
    assert.equal(allLogs.includes(validNearCap.tokenHash), false);
  } finally {
    console.error = origConsoleError;
    process.env = prev;
  }
});

test("Phase 2N Task 4: /api/v1/plans handles missing schema gracefully but does not hide permission/DB errors", async () => {
  const prev = setupTestEnv();
  const origConsoleError = console.error;
  console.error = () => {};

  try {
    let settingsMode = "ok";
    const mockSsr = {
      from(table) {
        return {
          select() {
            return this;
          },
          eq() {
            return this;
          },
          order() {
            return Promise.resolve({ data: [], error: null });
          },
          async maybeSingle() {
            if (table !== "platform_billing_settings") {
              return { data: null, error: null };
            }
            if (settingsMode === "schema_missing") {
              return {
                data: null,
                error: { code: "PGRST205", message: "Table not found" },
              };
            }
            if (settingsMode === "permission_denied") {
              return {
                data: null,
                error: { code: "42501", message: "permission denied for table platform_billing_settings" },
              };
            }
            return {
              data: {
                default_trial_days: 14,
                grace_period_days: 3,
                enforce_plan_limits: false,
              },
              error: null,
            };
          },
        };
      },
    };

    const plansRoute = loadTsModule("src/app/api/v1/plans/route.ts", {
      "next/server": { NextResponse: MockNextResponse },
      "src/lib/supabase/server.ts": {
        createSupabaseServerClient: async () => mockSsr,
      },
    });

    // 1. Healthy DB settings
    settingsMode = "ok";
    const okRes = await plansRoute.GET();
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.data.schemaReady, true);
    assert.equal(okJson.data.settings.grace_period_days, 3);

    // 2. Intentional pre-migration missing schema fallback
    settingsMode = "schema_missing";
    const missingRes = await plansRoute.GET();
    assert.equal(missingRes.status, 200);
    assert.equal((await missingRes.json()).data.schemaReady, false);

    // 3. Genuine permission error (42501) is surfaced (500), never silently masked as 200 default settings
    settingsMode = "permission_denied";
    const permRes = await plansRoute.GET();
    assert.equal(permRes.status, 500);
  } finally {
    console.error = origConsoleError;
    process.env = prev;
  }
});

test("Phase 2N Task 3 & 6: Draft 1 includes atomic secret-free audit_logs insert and Draft 2 remains clean", () => {
  const draft1 = fs.readFileSync(
    path.join(
      ROOT,
      "supabase/drafts/20261228000001_guest_checkout_cancel_capability.sql",
    ),
    "utf8",
  );
  assert.match(draft1, /insert into public\.audit_logs/i);
  assert.match(draft1, /payment\.guest_hold_cancelled/);
  const auditSnippet = draft1.split("insert into public.audit_logs")[1] ?? "";
  assert.equal(auditSnippet.includes("p_token_hash"), false);
  assert.equal(auditSnippet.includes("guest_cancel_token_hash"), false);

  const draft2 = fs.readFileSync(
    path.join(
      ROOT,
      "supabase/drafts/20261228000002_harden_legacy_table_grants.sql",
    ),
    "utf8",
  );
  assert.match(draft2, /grant select, insert, update, delete on table public\.audit_logs to service_role;/i);
});
