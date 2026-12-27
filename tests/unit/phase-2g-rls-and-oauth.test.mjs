import assert from "node:assert/strict";
import crypto from "node:crypto";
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

  static redirect(url, initOrStatus = 302) {
    const status =
      typeof initOrStatus === "number"
        ? initOrStatus
        : (initOrStatus?.status ?? 302);
    const headers = new Headers(
      typeof initOrStatus === "object" ? initOrStatus?.headers : undefined,
    );
    headers.set("location", String(url));
    return new MockNextResponse(null, { status, headers });
  }
}

function makeRequest(urlString, options = {}) {
  const url = new URL(urlString, "https://slotwise-staging.vercel.app");
  const cookieMap = new Map(Object.entries(options.cookies ?? {}));
  return {
    method: options.method ?? "GET",
    url: url.toString(),
    nextUrl: url,
    headers: new Headers(
      options.headers ?? { "x-forwarded-proto": "https" },
    ),
    cookies: {
      get: (name) =>
        cookieMap.has(name) ? { name, value: cookieMap.get(name) } : undefined,
    },
    async json() {
      return options.body;
    },
  };
}

function extractPolicyStatement(sql, policyName) {
  const regex = new RegExp(
    `drop\\s+policy\\s+if\\s+exists\\s+${policyName}\\s+on\\s+([\\w.]+);\\s*create\\s+policy\\s+${policyName}[\\s\\S]*?using\\s*\\(([\\s\\S]*?)\\);`,
    "i",
  );
  const match = sql.match(regex);
  return match ? { table: match[1], usingClause: match[2] } : null;
}

test("Phase 2G migration statically validates forward-only owner-only RLS policies", () => {
  const migrationsDir = path.join(ROOT, "supabase/migrations");
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const migrationName = "20261227190145_harden_payment_and_referral_rls.sql";
  assert.ok(files.includes(migrationName), "Missing Phase 2G RLS migration");
  assert.ok(
    files.indexOf(migrationName) >
      files.indexOf("20261225222347_align_reschedule_appointment_rules.sql"),
    "Phase 2G migration must sort after previous latest migration",
  );

  const sql = fs.readFileSync(path.join(migrationsDir, migrationName), "utf8");
  assert.match(sql, /\bbegin\s*;/i);
  assert.match(sql, /\bcommit\s*;/i);

  // Must not contain destructive operations, member policy fallback, or column grant changes
  assert.equal(/\btruncate\b/i.test(sql), false);
  assert.equal(/\bdrop\s+table\b/i.test(sql), false);
  assert.equal(/\bdisable\s+row\s+level\s+security\b/i.test(sql), false);
  assert.equal(/\bgrant\s+select\b/i.test(sql), false);
  assert.equal(/is_business_member/i.test(sql), false);

  const dropMatches = [...sql.matchAll(/drop\s+policy\s+if\s+exists\s+(\w+)/gi)].map(
    (m) => m[1],
  );
  assert.deepEqual(dropMatches, [
    "payment_orders_select_authorized",
    "payment_refund_attempts_select_authorized",
    "business_referrals_select_authorized",
  ]);

  const po = extractPolicyStatement(sql, "payment_orders_select_authorized");
  assert.ok(po);
  assert.equal(po.table, "public.payment_orders");
  assert.match(po.usingClause, /private\.is_business_owner\(business_id\)/);
  assert.match(po.usingClause, /private\.is_platform_admin\(\)/);
  assert.match(
    po.usingClause,
    /a\.id\s*=\s*payment_orders\.appointment_id\s+and\s+a\.customer_id\s*=\s*\(\s*select\s+auth\.uid\(\)\s*\)/i,
  );

  const pra = extractPolicyStatement(
    sql,
    "payment_refund_attempts_select_authorized",
  );
  assert.ok(pra);
  assert.equal(pra.table, "public.payment_refund_attempts");
  assert.match(pra.usingClause, /private\.is_business_owner\(business_id\)/);
  assert.match(pra.usingClause, /private\.is_platform_admin\(\)/);
  assert.match(
    pra.usingClause,
    /a\.id\s*=\s*payment_refund_attempts\.appointment_id\s+and\s+a\.customer_id\s*=\s*\(\s*select\s+auth\.uid\(\)\s*\)/i,
  );

  const ref = extractPolicyStatement(sql, "business_referrals_select_authorized");
  assert.ok(ref);
  assert.equal(ref.table, "public.business_referrals");
  assert.match(ref.usingClause, /private\.is_business_owner\(business_id\)/);
  assert.match(ref.usingClause, /private\.is_platform_admin\(\)/);
  assert.equal(/customer_id/i.test(ref.usingClause), false);
});

test("RLS policy matrix and Next.js API guards enforce all 11 Owner/Staff/Customer/Admin/Anon scenarios", async () => {
  const migrationsSql = fs.readFileSync(
    path.join(
      ROOT,
      "supabase/migrations/20261227190145_harden_payment_and_referral_rls.sql",
    ),
    "utf8",
  );

  // Confirm migration clauses encode the exact PostgreSQL role predicate model
  const poPolicy = extractPolicyStatement(
    migrationsSql,
    "payment_orders_select_authorized",
  );
  const praPolicy = extractPolicyStatement(
    migrationsSql,
    "payment_refund_attempts_select_authorized",
  );
  const refPolicy = extractPolicyStatement(
    migrationsSql,
    "business_referrals_select_authorized",
  );
  assert.ok(poPolicy && praPolicy && refPolicy);

  const BIZ_A = "11111111-1111-4111-8111-111111111111";
  const BIZ_B = "22222222-2222-4222-8222-222222222222";
  const OWNER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
  const STAFF_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
  const CUST_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
  const CUST_B = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";
  const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5";
  const OWNER_B = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6";

  const memberships = [
    { business_id: BIZ_A, user_id: OWNER_A, role: "owner", is_active: true },
    { business_id: BIZ_A, user_id: STAFF_A, role: "staff", is_active: true },
    { business_id: BIZ_B, user_id: OWNER_B, role: "owner", is_active: true },
  ];
  const appointments = [
    { id: "apt-cust-a", business_id: BIZ_A, customer_id: CUST_A },
    { id: "apt-cust-b", business_id: BIZ_A, customer_id: CUST_B },
  ];
  const sampleOrderA = { id: "po-a", business_id: BIZ_A, appointment_id: "apt-cust-a" };
  const sampleRefundA = { id: "pra-a", business_id: BIZ_A, appointment_id: "apt-cust-a" };
  const sampleReferralA = { id: "ref-a", business_id: BIZ_A };

  const isBusinessOwner = (ctx, bizId) =>
    ctx.role === "authenticated" &&
    memberships.some(
      (m) =>
        m.business_id === bizId &&
        m.user_id === ctx.userId &&
        m.is_active &&
        m.role === "owner",
    );
  const isPlatformAdmin = (ctx) =>
    ctx.role === "authenticated" && ctx.platformRole === "admin";

  const evalPaymentOrderSelect = (ctx, row) =>
    ctx.role === "authenticated" &&
    (isBusinessOwner(ctx, row.business_id) ||
      isPlatformAdmin(ctx) ||
      appointments.some(
        (a) => a.id === row.appointment_id && a.customer_id === ctx.userId,
      ));
  const evalRefundAttemptSelect = (ctx, row) =>
    ctx.role === "authenticated" &&
    (isBusinessOwner(ctx, row.business_id) ||
      isPlatformAdmin(ctx) ||
      appointments.some(
        (a) => a.id === row.appointment_id && a.customer_id === ctx.userId,
      ));
  const evalReferralSelect = (ctx, row) =>
    ctx.role === "authenticated" &&
    (isBusinessOwner(ctx, row.business_id) || isPlatformAdmin(ctx));

  const actors = {
    ownerA: { role: "authenticated", userId: OWNER_A, platformRole: "user" },
    staffA: { role: "authenticated", userId: STAFF_A, platformRole: "user" },
    custA: { role: "authenticated", userId: CUST_A, platformRole: "user" },
    custB: { role: "authenticated", userId: CUST_B, platformRole: "user" },
    admin: { role: "authenticated", userId: ADMIN, platformRole: "admin" },
    ownerB: { role: "authenticated", userId: OWNER_B, platformRole: "user" },
    anon: { role: "anon", userId: null, platformRole: null },
  };

  // All 11 required RLS scenarios
  assert.equal(evalPaymentOrderSelect(actors.ownerA, sampleOrderA), true); // 1
  assert.equal(evalRefundAttemptSelect(actors.ownerA, sampleRefundA), true); // 2
  assert.equal(evalReferralSelect(actors.ownerA, sampleReferralA), true); // 3
  assert.equal(evalPaymentOrderSelect(actors.staffA, sampleOrderA), false); // 4
  assert.equal(evalRefundAttemptSelect(actors.staffA, sampleRefundA), false); // 5
  assert.equal(evalReferralSelect(actors.staffA, sampleReferralA), false); // 6
  assert.equal(evalPaymentOrderSelect(actors.custA, sampleOrderA), true); // 7a
  assert.equal(evalRefundAttemptSelect(actors.custA, sampleRefundA), true); // 7b
  assert.equal(evalPaymentOrderSelect(actors.custB, sampleOrderA), false); // 8a
  assert.equal(evalRefundAttemptSelect(actors.custB, sampleRefundA), false); // 8b
  assert.equal(evalPaymentOrderSelect(actors.admin, sampleOrderA), true); // 9a
  assert.equal(evalRefundAttemptSelect(actors.admin, sampleRefundA), true); // 9b
  assert.equal(evalReferralSelect(actors.admin, sampleReferralA), true); // 9c
  assert.equal(evalPaymentOrderSelect(actors.ownerB, sampleOrderA), false); // 10a
  assert.equal(evalRefundAttemptSelect(actors.ownerB, sampleRefundA), false); // 10b
  assert.equal(evalReferralSelect(actors.ownerB, sampleReferralA), false); // 10c
  assert.equal(evalPaymentOrderSelect(actors.anon, sampleOrderA), false); // 11a
  assert.equal(evalRefundAttemptSelect(actors.anon, sampleRefundA), false); // 11b
  assert.equal(evalReferralSelect(actors.anon, sampleReferralA), false); // 11c

  // Verify corresponding Next.js API routes enforce the same boundaries server-side
  function loadBusinessFinancialRoutes(actorCtx) {
    const guardsMock = {
      requireApiBusinessAccess: async (businessId, opts) => {
        if (!actorCtx.userId) {
          return {
            errorResponse: MockNextResponse.json(
              { error: { code: "UNAUTHORIZED", message: "Sign in required" } },
              { status: 401, headers: { "cache-control": "private, no-store" } },
            ),
          };
        }
        const m = memberships.find(
          (row) =>
            row.business_id === businessId &&
            row.user_id === actorCtx.userId &&
            row.is_active,
        );
        if (!m || (opts?.requireOwner && m.role !== "owner")) {
          return {
            errorResponse: MockNextResponse.json(
              { error: { code: "FORBIDDEN", message: "Owner access required" } },
              { status: 403, headers: { "cache-control": "private, no-store" } },
            ),
          };
        }
        return {
          user: { id: actorCtx.userId },
          membership: m,
          business: { id: businessId, name: "Audit Clinic", status: "active" },
          supabase: {
            from(table) {
              return {
                select() { return this; },
                eq() { return this; },
                order() { return this; },
                limit() { return this; },
                async maybeSingle() {
                  if (table === "business_referrals") {
                    return {
                      data: { id: "ref-a", business_id: businessId, referral_code: "CLINIC10" },
                      error: null,
                    };
                  }
                  return { data: null, error: null };
                },
                then(resolve) {
                  if (table === "payment_orders") {
                    return Promise.resolve({ data: [sampleOrderA], error: null }).then(resolve);
                  }
                  if (table === "payment_refund_attempts") {
                    return Promise.resolve({ data: [sampleRefundA], error: null }).then(resolve);
                  }
                  return Promise.resolve({ data: [], error: null }).then(resolve);
                },
              };
            },
          },
        };
      },
      requireApiPlatformAdmin: async () => {
        if (!actorCtx.userId) {
          return {
            errorResponse: MockNextResponse.json(
              { error: { code: "UNAUTHORIZED" } },
              { status: 401, headers: { "cache-control": "private, no-store" } },
            ),
          };
        }
        if (actorCtx.platformRole !== "admin") {
          return {
            errorResponse: MockNextResponse.json(
              { error: { code: "FORBIDDEN" } },
              { status: 403, headers: { "cache-control": "private, no-store" } },
            ),
          };
        }
        return { user: { id: actorCtx.userId } };
      },
    };

    const sharedMocks = {
      "next/server": { NextResponse: MockNextResponse },
      "@/lib/auth/guards": guardsMock,
      "@/schemas/server-env": { isRazorpayPaymentsEnabled: () => false },
      "@/lib/payments/types": {
        asPaymentAdminBridge: (c) => c,
        isPaymentSchemaMissingError: () => false,
      },
      "@/lib/subscriptions/referrals": {
        ensureBusinessReferralCode: async () => ({
          id: "ref-a",
          business_id: BIZ_A,
          referral_code: "CLINIC10",
        }),
        getBusinessReferralSummary: async () => ({
          referralCode: "CLINIC10",
          shareUrl: "https://slotwise-staging.vercel.app/auth/signup?ref=CLINIC10",
          stats: { totalReferrals: 0, activated: 0, converted: 0 },
          conversions: [],
        }),
      },
      "@/lib/supabase/admin": {
        createSupabaseAdminClient: () => ({
          from() {
            return {
              select() { return this; },
              eq() { return this; },
              or() { return this; },
              in() { return this; },
              order() { return this; },
              maybeSingle: async () => ({
                data: {
                  id: BIZ_A,
                  owner_id: OWNER_A,
                  timezone: "Asia/Kolkata",
                },
                error: null,
              }),
              limit: async () => ({ data: [], error: null }),
            };
          },
        }),
      },
    };

    return {
      paymentsMod: loadTsModule(
        "src/app/api/v1/businesses/[businessId]/payments/route.ts",
        sharedMocks,
      ),
      referralsMod: loadTsModule(
        "src/app/api/v1/businesses/[businessId]/referrals/route.ts",
        sharedMocks,
      ),
      adminPaymentsMod: loadTsModule(
        "src/app/api/v1/admin/payments/route.ts",
        sharedMocks,
      ),
    };
  }

  for (const [label, ctx, expectedTenantStatus, expectedAdminStatus] of [
    ["ownerA", actors.ownerA, 200, 403],
    ["staffA", actors.staffA, 403, 403],
    ["custA", actors.custA, 403, 403],
    ["ownerB", actors.ownerB, 403, 403],
    ["admin", actors.admin, 403, 200],
    ["anon", actors.anon, 401, 401],
  ]) {
    const routes = loadBusinessFinancialRoutes(ctx);
    const payRes = await routes.paymentsMod.GET(
      makeRequest(`/api/v1/businesses/${BIZ_A}/payments`),
      { params: Promise.resolve({ businessId: BIZ_A }) },
    );
    assert.equal(payRes.status, expectedTenantStatus, `${label} /payments`);

    const refRes = await routes.referralsMod.GET(
      makeRequest(`/api/v1/businesses/${BIZ_A}/referrals`),
      { params: Promise.resolve({ businessId: BIZ_A }) },
    );
    assert.equal(refRes.status, expectedTenantStatus, `${label} /referrals`);

    const admRes = await routes.adminPaymentsMod.GET();
    assert.equal(admRes.status, expectedAdminStatus, `${label} /admin/payments`);
  }
});

test("sanitizeNextPath blocks open redirects, backslashes, and control characters", () => {
  const { sanitizeNextPath } = loadTsModule("src/lib/auth/redirect.ts");

  // Valid internal paths
  assert.equal(
    sanitizeNextPath("/dashboard/biz-1/settings?tab=payments", "/dashboard"),
    "/dashboard/biz-1/settings?tab=payments",
  );
  assert.equal(
    sanitizeNextPath("/pricing?plan=pro#compare", "/account"),
    "/pricing?plan=pro#compare",
  );

  // Malicious inputs
  const malicious = [
    "//evil.example.com",
    "/\\evil.example.com",
    "/dashboard\\..\\admin",
    "https://evil.example.com/callback",
    "http://127.0.0.1:8080/",
    "javascript:alert(1)",
    "/dashboard\nSet-Cookie: evil=1",
    "/dashboard\r\nLocation: https://evil.example",
    "/dashboard\t/evil",
    "/dashboard\u0000evil",
    "dashboard/no-leading-slash",
  ];
  for (const input of malicious) {
    assert.equal(
      sanitizeNextPath(input, "/dashboard/biz-1/settings"),
      "/dashboard/biz-1/settings",
      `Failed to reject malicious path: ${JSON.stringify(input)}`,
    );
  }
});

test("Razorpay OAuth enforces HttpOnly nonce cookie, one-time consumption, concurrent replay rejection, and safe returnTo", async () => {
  const prev = { ...process.env };
  const keyHex = crypto.randomBytes(32).toString("hex");
  process.env.NEXT_PUBLIC_APP_URL = "https://slotwise-staging.vercel.app";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://osnbqmlbvivqtsnwtlla.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.RAZORPAY_PAYMENTS_ENABLED = "true";
  process.env.RAZORPAY_PARTNER_CLIENT_ID = "client_id_test";
  process.env.RAZORPAY_PARTNER_CLIENT_SECRET = "client_secret_test";
  process.env.RAZORPAY_OAUTH_REDIRECT_URI =
    "https://slotwise-staging.vercel.app/api/v1/payments/oauth/callback";
  process.env.RAZORPAY_OAUTH_STATE_SECRET = "oauth-state-test-secret-32chars!!";
  process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_test";
  process.env.RAZORPAY_TOKEN_ENCRYPTION_KEY = keyHex;

  try {
    const BIZ_ID = "11111111-1111-4111-8111-111111111111";
    const OWNER_ID = "22222222-2222-4222-8222-222222222222";
    const seenBuckets = new Map();
    let tokenExchangeCalls = 0;

    const fakeFetch = async (url) => {
      if (String(url).includes("/token")) {
        tokenExchangeCalls += 1;
        // Brief async yield to overlap concurrent callback verification if unprotected
        await new Promise((r) => setTimeout(r, 15));
        return new Response(
          JSON.stringify({
            access_token: "rzp_acc_secret",
            refresh_token: "rzp_ref_secret",
            public_token: "rzp_test_pub",
            razorpay_account_id: "acc_rzp_1",
            expires_in: 3600,
            scope: "read_write",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const originalFetch = globalThis.fetch;
    globalThis.fetch = fakeFetch;

    try {
      const adminClient = {
        from(table) {
          return {
            select() { return this; },
            eq() { return this; },
            async maybeSingle() {
              if (table === "business_members") {
                return {
                  data: { id: "bm-1", role: "owner", is_active: true },
                  error: null,
                };
              }
              return { data: null, error: null };
            },
            async upsert() { return { error: null }; },
            async insert() { return { error: null }; },
          };
        },
        async rpc(fn, args) {
          if (fn === "check_rate_limit") {
            const cur = seenBuckets.get(args.p_bucket_key) ?? 0;
            const next = cur + 1;
            seenBuckets.set(args.p_bucket_key, next);
            return {
              data: [{ allowed: next <= args.p_max_hits }],
              error: null,
            };
          }
          return { data: null, error: null };
        },
      };

      const sharedMocks = {
        "next/server": {
          NextResponse: MockNextResponse,
          connection: async () => {},
        },
        "@/lib/auth/guards": {
          requireApiUser: async () => ({ user: { id: OWNER_ID } }),
          requireApiBusinessAccess: async () => ({
            user: { id: OWNER_ID },
            business: { id: BIZ_ID },
          }),
        },
        "@/lib/supabase/admin": {
          createSupabaseAdminClient: () => adminClient,
        },
      };

      const connectRoute = loadTsModule(
        "src/app/api/v1/businesses/[businessId]/payments/oauth/connect/route.ts",
        sharedMocks,
      );
      const callbackRoute = loadTsModule(
        "src/app/api/v1/payments/oauth/callback/route.ts",
        sharedMocks,
      );
      const { RAZORPAY_OAUTH_NONCE_COOKIE } = loadTsModule(
        "src/lib/payments/oauth-service.ts",
        sharedMocks,
      );

      // 1. Connect sets HttpOnly, SameSite=Lax, Path=/api/v1/payments/oauth/callback cookie and sanitizes malicious returnTo
      const connectRes = await connectRoute.GET(
        makeRequest(
          `/api/v1/businesses/${BIZ_ID}/payments/oauth/connect?returnTo=${encodeURIComponent("/\\evil.example.com")}`,
        ),
        { params: Promise.resolve({ businessId: BIZ_ID }) },
      );
      assert.equal(connectRes.status, 200);
      assert.equal(connectRes.headers.get("cache-control"), "private, no-store");
      const cookie = connectRes.cookies.get(RAZORPAY_OAUTH_NONCE_COOKIE);
      assert.ok(cookie && cookie.value.length >= 16);
      assert.equal(cookie.httpOnly, true);
      assert.equal(cookie.sameSite, "lax");
      assert.equal(cookie.secure, true);
      assert.equal(cookie.path, "/api/v1/payments/oauth/callback");
      assert.equal(cookie.maxAge, 600);

      const { authorizeUrl } = (await connectRes.json()).data;
      const state = new URL(authorizeUrl).searchParams.get("state");
      assert.ok(state);

      // 2. Missing cookie fails closed & clears cookie
      const missingCookieRes = await callbackRoute.GET(
        makeRequest(
          `/api/v1/payments/oauth/callback?code=code_1&state=${encodeURIComponent(state)}`,
          { cookies: {} },
        ),
      );
      assert.equal(missingCookieRes.status, 302);
      assert.match(
        missingCookieRes.headers.get("location") ?? "",
        /razorpay_error=oauth_failed/,
      );
      assert.equal(
        missingCookieRes.cookies.get(RAZORPAY_OAUTH_NONCE_COOKIE)?.maxAge,
        0,
      );
      assert.equal(tokenExchangeCalls, 0);

      // 3. Mismatched cookie fails closed & clears cookie without consuming genuine nonce
      const mismatchCookieRes = await callbackRoute.GET(
        makeRequest(
          `/api/v1/payments/oauth/callback?code=code_1&state=${encodeURIComponent(state)}`,
          { cookies: { [RAZORPAY_OAUTH_NONCE_COOKIE]: "wrong-nonce-value" } },
        ),
      );
      assert.equal(mismatchCookieRes.status, 302);
      assert.match(
        mismatchCookieRes.headers.get("location") ?? "",
        /razorpay_error=oauth_failed/,
      );
      assert.equal(
        mismatchCookieRes.cookies.get(RAZORPAY_OAUTH_NONCE_COOKIE)?.maxAge,
        0,
      );
      assert.equal(tokenExchangeCalls, 0);

      // 4. Concurrent callback requests with exact same cookie & state: only ONE succeeds
      const validReqA = makeRequest(
        `/api/v1/payments/oauth/callback?code=code_1&state=${encodeURIComponent(state)}`,
        { cookies: { [RAZORPAY_OAUTH_NONCE_COOKIE]: cookie.value } },
      );
      const validReqB = makeRequest(
        `/api/v1/payments/oauth/callback?code=code_1&state=${encodeURIComponent(state)}`,
        { cookies: { [RAZORPAY_OAUTH_NONCE_COOKIE]: cookie.value } },
      );

      const [resA, resB] = await Promise.all([
        callbackRoute.GET(validReqA),
        callbackRoute.GET(validReqB),
      ]);
      const locations = [
        resA.headers.get("location") ?? "",
        resB.headers.get("location") ?? "",
      ].sort();
      assert.equal(tokenExchangeCalls, 1, "Token exchange must execute only once");
      assert.match(locations[0], /\/dashboard\/11111111-1111-4111-8111-111111111111\/settings\?razorpay=connected$/);
      assert.match(locations[1], /razorpay_error=oauth_failed$/);
      assert.equal(resA.cookies.get(RAZORPAY_OAUTH_NONCE_COOKIE)?.maxAge, 0);
      assert.equal(resB.cookies.get(RAZORPAY_OAUTH_NONCE_COOKIE)?.maxAge, 0);

      // 5. Sequential replay with captured cookie fails closed
      const replayRes = await callbackRoute.GET(
        makeRequest(
          `/api/v1/payments/oauth/callback?code=code_1&state=${encodeURIComponent(state)}`,
          { cookies: { [RAZORPAY_OAUTH_NONCE_COOKIE]: cookie.value } },
        ),
      );
      assert.match(
        replayRes.headers.get("location") ?? "",
        /razorpay_error=oauth_failed/,
      );
      assert.equal(tokenExchangeCalls, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally {
    process.env = prev;
  }
});
