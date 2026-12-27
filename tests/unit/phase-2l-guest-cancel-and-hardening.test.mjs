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
  headers = { "x-real-ip": "203.0.113.10" },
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
  process.env.RAZORPAY_TOKEN_ENCRYPTION_KEY = "a".repeat(64);
  return prev;
}

const BIZ_A = "11111111-1111-4111-8111-111111111111";
const BIZ_B = "22222222-2222-4222-8222-222222222222";
const SVC_A = "33333333-3333-4333-8333-333333333333";
const APT_GUEST = "44444444-4444-4444-8444-444444444444";
const APT_CUST = "55555555-5555-4555-8555-555555555555";
const APT_OTHER = "66666666-6666-4666-8666-666666666666";
const PO_GUEST = "77777777-7777-4777-8777-777777777777";
const PO_CUST = "88888888-8888-4888-8888-888888888888";
const PA_A = "99999999-9999-4999-8999-999999999999";
const CUST_A = "aaaa1111-1111-4111-8111-111111111111";
const CUST_B = "bbbb2222-2222-4222-8222-222222222222";

test("K-03 crypto capability enforces binding, domain separation, constant-time checks, and expiry", () => {
  const prev = setupTestEnv();
  try {
    const cryptoMod = loadTsModule("src/lib/payments/crypto.ts");
    const nowMs = Date.now();
    const cap = cryptoMod.createSignedGuestCancelCapability(
      {
        businessId: BIZ_A,
        appointmentId: APT_GUEST,
        paymentOrderId: PO_GUEST,
        providerOrderId: "order_rzp_guest_1",
        expiresAtIso: new Date(nowMs + 600_000).toISOString(),
        nowMs,
      },
      process.env.RAZORPAY_OAUTH_STATE_SECRET,
    );

    assert.equal(cap.tokenHash, cryptoMod.computeSha256Hex(cap.token));
    assert.match(cap.tokenHash, /^[a-f0-9]{64}$/);
    assert.equal(cap.token.includes(cap.tokenHash), false);

    // Valid exact verification passes
    const verified = cryptoMod.verifySignedGuestCancelCapability(
      cap.token,
      process.env.RAZORPAY_OAUTH_STATE_SECRET,
      {
        businessId: BIZ_A,
        appointmentId: APT_GUEST,
        paymentOrderId: PO_GUEST,
        providerOrderId: "order_rzp_guest_1",
        nowMs: nowMs + 1000,
      },
    );
    assert.equal(verified.appointmentId, APT_GUEST);

    // Domain separation: OAuth state token cannot verify as guest cancel capability
    const oauthState = cryptoMod.createSignedOAuthState(
      { businessId: BIZ_A, userId: CUST_A, returnTo: "/dashboard" },
      process.env.RAZORPAY_OAUTH_STATE_SECRET,
    );
    assert.throws(
      () =>
        cryptoMod.verifySignedGuestCancelCapability(
          oauthState,
          process.env.RAZORPAY_OAUTH_STATE_SECRET,
        ),
      /GUEST_CANCEL_INVALID_SIGNATURE/,
    );

    // Wrong business, wrong appointment, wrong paymentOrder, wrong providerOrder, expired
    assert.throws(
      () =>
        cryptoMod.verifySignedGuestCancelCapability(
          cap.token,
          process.env.RAZORPAY_OAUTH_STATE_SECRET,
          { businessId: BIZ_B, nowMs },
        ),
      /GUEST_CANCEL_MISMATCH/,
    );
    assert.throws(
      () =>
        cryptoMod.verifySignedGuestCancelCapability(
          cap.token,
          process.env.RAZORPAY_OAUTH_STATE_SECRET,
          { appointmentId: APT_OTHER, nowMs },
        ),
      /GUEST_CANCEL_MISMATCH/,
    );
    assert.throws(
      () =>
        cryptoMod.verifySignedGuestCancelCapability(
          cap.token,
          process.env.RAZORPAY_OAUTH_STATE_SECRET,
          { paymentOrderId: PO_CUST, nowMs },
        ),
      /GUEST_CANCEL_MISMATCH/,
    );
    assert.throws(
      () =>
        cryptoMod.verifySignedGuestCancelCapability(
          cap.token,
          process.env.RAZORPAY_OAUTH_STATE_SECRET,
          { providerOrderId: "order_wrong", nowMs },
        ),
      /GUEST_CANCEL_MISMATCH/,
    );
    assert.throws(
      () =>
        cryptoMod.verifySignedGuestCancelCapability(
          cap.token,
          process.env.RAZORPAY_OAUTH_STATE_SECRET,
          { nowMs: nowMs + 601_000 },
        ),
      /GUEST_CANCEL_EXPIRED/,
    );
  } finally {
    process.env = prev;
  }
});

test("K-03 guest cancellation flow enforces HttpOnly cookie, DB hash, replay/concurrency, anti-enumeration, and customer isolation", async () => {
  const prev = setupTestEnv();
  try {
    const state = {
      currentUser: null,
      useDraftMigrationRpc: true,
      orders: new Map([
        [
          PO_GUEST,
          {
            id: PO_GUEST,
            business_id: BIZ_A,
            appointment_id: APT_GUEST,
            provider_order_id: "order_guest_1",
            status: "created",
            guest_cancel_token_hash: null,
            guest_cancel_token_expires_at: null,
            guest_cancel_token_used_at: null,
          },
        ],
        [
          PO_CUST,
          {
            id: PO_CUST,
            business_id: BIZ_A,
            appointment_id: APT_CUST,
            provider_order_id: "order_cust_1",
            status: "created",
            guest_cancel_token_hash: null,
            guest_cancel_token_expires_at: null,
            guest_cancel_token_used_at: null,
          },
        ],
      ]),
      appointments: new Map([
        [
          APT_GUEST,
          {
            id: APT_GUEST,
            business_id: BIZ_A,
            customer_id: null,
            status: "pending_payment",
          },
        ],
        [
          APT_CUST,
          {
            id: APT_CUST,
            business_id: BIZ_A,
            customer_id: CUST_A,
            status: "pending_payment",
          },
        ],
      ]),
      rateBuckets: new Map(),
      releasedCalls: 0,
    };

    const mockAdmin = {
      from(table) {
        const filters = {};
        const chain = {
          select() {
            return chain;
          },
          eq(col, val) {
            filters[col] = val;
            return chain;
          },
          async maybeSingle() {
            if (table === "payment_orders") {
              for (const row of state.orders.values()) {
                if (
                  (!filters.appointment_id || row.appointment_id === filters.appointment_id) &&
                  (!filters.provider_order_id ||
                    row.provider_order_id === filters.provider_order_id)
                ) {
                  return { data: { ...row }, error: null };
                }
              }
              return { data: null, error: null };
            }
            if (table === "appointments") {
              const apt = state.appointments.get(filters.id);
              return { data: apt ? { ...apt } : null, error: null };
            }
            if (table === "business_payment_accounts") {
              return {
                data: {
                  id: PA_A,
                  business_id: BIZ_A,
                  connection_status: "connected",
                  public_token: "rzp_test_pub",
                  access_token_encrypted: null,
                  refresh_token_encrypted: null,
                  token_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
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
          const hits = (state.rateBuckets.get(args.p_bucket_key) ?? 0) + 1;
          state.rateBuckets.set(args.p_bucket_key, hits);
          return {
            data: [{ allowed: hits <= args.p_max_hits }],
            error: null,
          };
        }
        if (fn === "reserve_appointment_for_payment") {
          const expiresAt = new Date(Date.now() + 600_000).toISOString();
          state.orders.set(PO_GUEST, {
            id: PO_GUEST,
            business_id: BIZ_A,
            appointment_id: APT_GUEST,
            provider_order_id: "order_guest_1",
            status: "created",
            guest_cancel_token_hash: null,
            guest_cancel_token_expires_at: null,
            guest_cancel_token_used_at: null,
          });
          state.appointments.set(APT_GUEST, {
            id: APT_GUEST,
            business_id: BIZ_A,
            customer_id: null,
            status: "pending_payment",
          });
          return {
            data: [
              {
                reservation_outcome: "reused_order",
                appointment_id: APT_GUEST,
                payment_order_id: PO_GUEST,
                payment_account_id: PA_A,
                provider_order_id: "order_guest_1",
                order_status: "created",
                booking_code: "SW-GUEST1",
                expected_amount_subunits: 50000,
                currency: "INR",
                payment_expires_at: expiresAt,
              },
            ],
            error: null,
          };
        }
        if (fn === "set_payment_order_cancel_token_hash") {
          if (!state.useDraftMigrationRpc) {
            return { data: null, error: { code: "PGRST202", message: "missing" } };
          }
          const order = state.orders.get(args.p_payment_order_id);
          if (!order || order.business_id !== args.p_business_id) {
            return { data: false, error: null };
          }
          order.guest_cancel_token_hash = args.p_token_hash;
          order.guest_cancel_token_expires_at = args.p_expires_at;
          order.guest_cancel_token_used_at = null;
          return { data: true, error: null };
        }
        if (fn === "consume_guest_cancel_and_release") {
          if (!state.useDraftMigrationRpc) {
            return { data: null, error: { code: "PGRST202", message: "missing" } };
          }
          const apt = state.appointments.get(args.p_appointment_id);
          const order = [...state.orders.values()].find(
            (o) => o.appointment_id === args.p_appointment_id,
          );
          if (
            !apt ||
            !order ||
            apt.customer_id !== null ||
            order.provider_order_id !== args.p_provider_order_id ||
            !order.guest_cancel_token_hash ||
            order.guest_cancel_token_used_at !== null ||
            new Date(order.guest_cancel_token_expires_at).getTime() <= Date.now() ||
            order.guest_cancel_token_hash !== args.p_token_hash
          ) {
            return {
              data: [{ authorized: false, released: false, reason: "unauthorized" }],
              error: null,
            };
          }
          order.guest_cancel_token_used_at = new Date().toISOString();
          apt.status = "cancelled";
          order.status = "cancelled";
          state.releasedCalls += 1;
          return {
            data: [{ authorized: true, released: true, reason: "released" }],
            error: null,
          };
        }
        if (fn === "release_unpaid_appointment") {
          const apt = state.appointments.get(args.p_appointment_id);
          if (!apt || apt.status !== "pending_payment") {
            return { data: false, error: null };
          }
          apt.status = "cancelled";
          state.releasedCalls += 1;
          return { data: true, error: null };
        }
        return { data: null, error: null };
      },
    };

    const mockSsrClient = {
      auth: {
        async getUser() {
          return { data: { user: state.currentUser }, error: null };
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

    const cryptoMod = loadTsModule("src/lib/payments/crypto.ts");
    // Pre-encrypt test access token so getValidMerchantCredentials succeeds without network
    const acctRow = (await mockAdmin.from("business_payment_accounts").maybeSingle()).data;
    const encAccess = cryptoMod.encryptSecretToken(
      "rzp_access_test",
      process.env.RAZORPAY_TOKEN_ENCRYPTION_KEY,
      BIZ_A,
    );
    mockAdmin.from = (table) => {
      const filters = {};
      const chain = {
        select() {
          return chain;
        },
        eq(col, val) {
          filters[col] = val;
          return chain;
        },
        async maybeSingle() {
          if (table === "business_payment_accounts") {
            return {
              data: { ...acctRow, access_token_encrypted: encAccess },
              error: null,
            };
          }
          if (table === "payment_orders") {
            for (const row of state.orders.values()) {
              if (
                (!filters.appointment_id || row.appointment_id === filters.appointment_id) &&
                (!filters.provider_order_id ||
                  row.provider_order_id === filters.provider_order_id)
              ) {
                return { data: { ...row }, error: null };
              }
            }
            return { data: null, error: null };
          }
          if (table === "appointments") {
            const apt = state.appointments.get(filters.id);
            return { data: apt ? { ...apt } : null, error: null };
          }
          return { data: null, error: null };
        },
      };
      return chain;
    };

    const mocks = {
      "next/server": { NextResponse: MockNextResponse },
      "src/lib/supabase/admin.ts": {
        createSupabaseAdminClient: () => mockAdmin,
      },
      "src/lib/supabase/server.ts": {
        createSupabaseServerClient: async () => mockSsrClient,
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

    // 1. Guest checkout issues HttpOnly cookie and omits capability from JSON body
    const checkoutReq = makeNextRequest({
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
        idempotencyKey: "idem_guest_k03_1",
      },
    });
    const checkoutRes = await checkoutRoute.POST(checkoutReq);
    assert.equal(checkoutRes.status, 201);
    assert.equal(checkoutRes.headers.get("cache-control"), "private, no-store");
    const checkoutJson = await checkoutRes.json();
    assert.equal("cancelToken" in checkoutJson.data.checkout, false);

    const cancelCookie = checkoutRes.cookies.get("slotwise_rzp_guest_cancel");
    assert.ok(cancelCookie?.value);
    assert.equal(cancelCookie.httpOnly, true);
    assert.equal(cancelCookie.sameSite, "lax");
    assert.equal(cancelCookie.secure, true);
    assert.equal(cancelCookie.path, "/api/v1/payments/cancel");

    // DB persisted ONLY the SHA-256 hash, never raw cookie value
    const persistedOrder = state.orders.get(PO_GUEST);
    assert.equal(
      persistedOrder.guest_cancel_token_hash,
      cryptoMod.computeSha256Hex(cancelCookie.value),
    );
    assert.notEqual(persistedOrder.guest_cancel_token_hash, cancelCookie.value);

    // 2. Missing capability -> 403 uniform error
    const missingRes = await cancelRoute.POST(
      makeNextRequest({
        body: { appointmentId: APT_GUEST, providerOrderId: "order_guest_1" },
      }),
    );
    assert.equal(missingRes.status, 403);
    assert.equal(missingRes.headers.get("cache-control"), "private, no-store");

    // 3. Invalid capability -> 403 & clears cookie
    const invalidRes = await cancelRoute.POST(
      makeNextRequest({
        body: { appointmentId: APT_GUEST, providerOrderId: "order_guest_1" },
        cookieMap: { slotwise_rzp_guest_cancel: "tampered.deadbeef" },
      }),
    );
    assert.equal(invalidRes.status, 403);
    assert.equal(invalidRes.cookies.get("slotwise_rzp_guest_cancel").maxAge, 0);

    // 4. Anti-enumeration: nonexistent (appointmentId, providerOrderId) returns SAME 403 as unauthorized customer hold
    const nonexistentRes = await cancelRoute.POST(
      makeNextRequest({
        body: { appointmentId: APT_OTHER, providerOrderId: "order_missing" },
      }),
    );
    const custHoldNoAuthRes = await cancelRoute.POST(
      makeNextRequest({
        body: { appointmentId: APT_CUST, providerOrderId: "order_cust_1" },
      }),
    );
    assert.equal(nonexistentRes.status, 403);
    assert.equal(custHoldNoAuthRes.status, 403);
    assert.deepEqual(await nonexistentRes.json(), await custHoldNoAuthRes.json());

    // 5. Wrong appointment / wrong providerOrderId -> 403
    const wrongAptRes = await cancelRoute.POST(
      makeNextRequest({
        body: { appointmentId: APT_OTHER, providerOrderId: "order_guest_1" },
        cookieMap: { slotwise_rzp_guest_cancel: cancelCookie.value },
      }),
    );
    const wrongOrderRes = await cancelRoute.POST(
      makeNextRequest({
        body: { appointmentId: APT_GUEST, providerOrderId: "order_wrong_1" },
        cookieMap: { slotwise_rzp_guest_cancel: cancelCookie.value },
      }),
    );
    assert.equal(wrongAptRes.status, 403);
    assert.equal(wrongOrderRes.status, 403);

    // 6. Authenticated user CANNOT exercise guest cancellation capability -> 403
    state.currentUser = { id: CUST_B };
    const authUsingGuestCapRes = await cancelRoute.POST(
      makeNextRequest({
        body: { appointmentId: APT_GUEST, providerOrderId: "order_guest_1" },
        cookieMap: { slotwise_rzp_guest_cancel: cancelCookie.value },
      }),
    );
    assert.equal(authUsingGuestCapRes.status, 403);

    // 7. Cross-customer cancellation denied even with a guest cookie -> 403
    const crossCustRes = await cancelRoute.POST(
      makeNextRequest({
        body: { appointmentId: APT_CUST, providerOrderId: "order_cust_1" },
        cookieMap: { slotwise_rzp_guest_cancel: cancelCookie.value },
      }),
    );
    assert.equal(crossCustRes.status, 403);

    // 8. Authenticated owning customer cancellation succeeds without guest cookie -> 200
    state.currentUser = { id: CUST_A };
    const custOwnRes = await cancelRoute.POST(
      makeNextRequest({
        body: { appointmentId: APT_CUST, providerOrderId: "order_cust_1" },
      }),
    );
    assert.equal(custOwnRes.status, 200);
    assert.equal((await custOwnRes.json()).data.released, true);

    // 9. Concurrent guest cancellation attempts: at most 1 succeeds, second rejected with 403
    state.currentUser = null;
    const [r1, r2] = await Promise.all([
      cancelRoute.POST(
        makeNextRequest({
          body: { appointmentId: APT_GUEST, providerOrderId: "order_guest_1" },
          cookieMap: { slotwise_rzp_guest_cancel: cancelCookie.value },
        }),
      ),
      cancelRoute.POST(
        makeNextRequest({
          body: { appointmentId: APT_GUEST, providerOrderId: "order_guest_1" },
          cookieMap: { slotwise_rzp_guest_cancel: cancelCookie.value },
        }),
      ),
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 403]);
    assert.equal(r1.cookies.get("slotwise_rzp_guest_cancel").maxAge, 0);

    // 10. Explicit replay after consumption -> 403
    const replayRes = await cancelRoute.POST(
      makeNextRequest({
        body: { appointmentId: APT_GUEST, providerOrderId: "order_guest_1" },
        cookieMap: { slotwise_rzp_guest_cancel: cancelCookie.value },
      }),
    );
    assert.equal(replayRes.status, 403);

    // 11. Missing Draft 1 RPC (when migration is not yet applied) fails closed without fallback
    state.useDraftMigrationRpc = false;
    const missingRpcExpiry = new Date(Date.now() + 60_000).toISOString();
    const fallbackCap = cryptoMod.createSignedGuestCancelCapability(
      {
        businessId: BIZ_A,
        appointmentId: APT_GUEST,
        paymentOrderId: PO_GUEST,
        providerOrderId: "order_guest_1",
        expiresAtIso: missingRpcExpiry,
      },
      process.env.RAZORPAY_OAUTH_STATE_SECRET,
    );
    state.appointments.get(APT_GUEST).status = "pending_payment";
    state.orders.get(PO_GUEST).status = "created";
    state.orders.get(PO_GUEST).guest_cancel_token_hash = fallbackCap.tokenHash;
    state.orders.get(PO_GUEST).guest_cancel_token_expires_at = missingRpcExpiry;
    state.orders.get(PO_GUEST).guest_cancel_token_used_at = null;
    const [fb1, fb2] = await Promise.all([
      cancelRoute.POST(
        makeNextRequest({
          body: { appointmentId: APT_GUEST, providerOrderId: "order_guest_1" },
          cookieMap: { slotwise_rzp_guest_cancel: fallbackCap.token },
        }),
      ),
      cancelRoute.POST(
        makeNextRequest({
          body: { appointmentId: APT_GUEST, providerOrderId: "order_guest_1" },
          cookieMap: { slotwise_rzp_guest_cancel: fallbackCap.token },
        }),
      ),
    ]);
    assert.deepEqual([fb1.status, fb2.status], [503, 503]);
  } finally {
    process.env = prev;
  }
});

test("Phase 2L draft migrations enforce K-03 atomic RPCs and K-02 legacy grant least privilege safely", () => {
  const draft1 = fs.readFileSync(
    path.join(ROOT, "supabase/drafts/20261228000001_guest_checkout_cancel_capability.sql"),
    "utf8",
  );
  assert.match(draft1, /\bbegin\s*;/i);
  assert.match(draft1, /\bcommit\s*;/i);
  assert.match(draft1, /guest_cancel_token_hash/);
  assert.match(draft1, /guest_cancel_token_used_at/);
  assert.match(draft1, /set search_path = ''/i);
  assert.match(draft1, /revoke all on function public\.consume_guest_cancel_and_release[\s\S]*from public, anon, authenticated;/i);
  assert.match(draft1, /grant execute on function public\.consume_guest_cancel_and_release[\s\S]*to service_role;/i);

  const draft2 = fs.readFileSync(
    path.join(ROOT, "supabase/drafts/20261228000002_harden_legacy_table_grants.sql"),
    "utf8",
  );
  assert.match(draft2, /\bbegin\s*;/i);
  assert.match(draft2, /\bcommit\s*;/i);
  assert.match(draft2, /revoke all on table public\.business_secrets from public, anon, authenticated;/i);
  assert.match(draft2, /revoke all on table public\.notification_outbox from public, anon, authenticated;/i);
  assert.match(draft2, /revoke all on table public\.audit_logs from public, anon, authenticated;/i);
  assert.match(draft2, /revoke all on table public\.appointments from public, anon, authenticated;/i);
  assert.match(draft2, /grant select on table public\.categories to anon;/i);
});
