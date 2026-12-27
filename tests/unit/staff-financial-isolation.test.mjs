import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const ROOT = process.cwd();

const BIZ_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_BIZ_ID = "99999999-9999-4999-8999-999999999999";

function loadTsModule(relPath, mocks = {}) {
  const fullPath = path.join(ROOT, relPath);
  const source = fs.readFileSync(fullPath, "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;

  const mod = { exports: {} };
  const fn = new Function("require", "module", "exports", transpiled);
  const customRequire = (id) => {
    if (Object.prototype.hasOwnProperty.call(mocks, id)) {
      return mocks[id];
    }
    if (id.startsWith("@/")) {
      const target = id.slice(2);
      const candidates = [
        path.join(ROOT, "src", `${target}.ts`),
        path.join(ROOT, "src", `${target}.tsx`),
        path.join(ROOT, "src", target, "index.ts"),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          const candidateRel = path.relative(ROOT, candidate);
          return loadTsModule(candidateRel, mocks);
        }
      }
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
    this._cookies = new Map();
    this.cookies = {
      set: (c) => this._cookies.set(c.name, c),
      get: (n) => this._cookies.get(n),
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

  static redirect(url, init = 302) {
    const status = typeof init === "number" ? init : (init.status ?? 302);
    const headers = new Headers(typeof init === "number" ? undefined : init.headers);
    headers.set("location", String(url));
    return new MockNextResponse(null, { status, headers });
  }
}

const nextServerMock = { NextResponse: MockNextResponse };
const apiResponse = loadTsModule("src/lib/api-response.ts", {
  "next/server": nextServerMock,
});

function buildGuardsWithRole({
  userId = "user-1",
  platformRole = "user",
  membershipRole = "staff",
  isMember = true,
  authenticated = true,
}) {
  const supabase = {
    auth: {
      getUser: async () =>
        authenticated
          ? {
              data: {
                user: {
                  id: userId,
                  email: `${userId}@slotwise.invalid`,
                  app_metadata: { platform_role: platformRole },
                },
              },
              error: null,
            }
          : { data: { user: null }, error: { message: "No session" } },
    },
    from: (table) => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => {
          if (table === "business_members") {
            return {
              data: isMember
                ? {
                    id: "mem-1",
                    business_id: BIZ_ID,
                    role: membershipRole,
                    display_name: "Test Member",
                    is_active: true,
                  }
                : null,
              error: null,
            };
          }
          if (table === "businesses") {
            return {
              data: {
                id: BIZ_ID,
                owner_id: "owner-1",
                name: "Audit Clinic",
                slug: "audit-clinic",
                status: "active",
                timezone: "Asia/Kolkata",
              },
              error: null,
            };
          }
          if (table === "business_payment_accounts") {
            return {
              data: {
                id: "bpa-1",
                business_id: BIZ_ID,
                provider: "razorpay",
                connection_status: "connected",
                razorpay_account_id: "acc_123",
                supported_currencies: ["INR"],
                is_live_mode: false,
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
        then: (resolve) => {
          if (table === "payment_orders") {
            return Promise.resolve({
              data: [
                {
                  id: "po-1",
                  business_id: BIZ_ID,
                  appointment_id: "apt-1",
                  provider_order_id: "order_123",
                  expected_amount_subunits: 50000,
                  captured_amount_subunits: 50000,
                  currency: "INR",
                  captured_currency: "INR",
                  status: "captured",
                  refund_status: "none",
                  refund_amount_subunits: 0,
                  created_at: "2026-12-20T00:00:00Z",
                },
              ],
              error: null,
            }).then(resolve);
          }
          if (table === "payment_refund_attempts") {
            return Promise.resolve({
              data: [
                {
                  id: "ra-1",
                  business_id: BIZ_ID,
                  payment_order_id: "po-1",
                  intended_amount_subunits: 10000,
                  status: "refund_processed",
                },
              ],
              error: null,
            }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return chain;
    },
  };

  const guards = loadTsModule("src/lib/auth/guards.ts", {
    "next/navigation": { redirect: () => {} },
    "next/server": nextServerMock,
    "@/lib/api-response": apiResponse,
    "@/lib/supabase/server": {
      createSupabaseServerClient: async () => supabase,
    },
  });

  return { guards, supabase };
}

function makeAdminFinancialMock(onQuery) {
  return {
    from: (table) => {
      onQuery(table);
      const chain = {
        select: () => chain,
        eq: () => chain,
        neq: () => chain,
        gte: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => {
          if (table === "platform_billing_settings") {
            return {
              data: {
                default_trial_days: 14,
                grace_period_days: 7,
                enforce_plan_limits: false,
              },
              error: null,
            };
          }
          if (table === "business_subscriptions") {
            return {
              data: {
                id: "sub-1",
                business_id: BIZ_ID,
                owner_id: "owner-1",
                plan_id: "plan-pro",
                pending_plan_id: null,
                billing_interval: "monthly",
                status: "active",
                trial_starts_at: null,
                trial_ends_at: null,
                current_period_start: null,
                current_period_end: null,
                grace_ends_at: null,
                cancel_at_period_end: false,
                cancelled_at: null,
                expired_at: null,
                provider: null,
                created_at: "2026-12-01T00:00:00Z",
                updated_at: "2026-12-01T00:00:00Z",
              },
              error: null,
            };
          }
          if (table === "business_referrals") {
            return {
              data: {
                referral_code: "AUDIT2026",
                is_active: true,
                created_at: "2026-12-01T00:00:00Z",
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
        then: (resolve) => {
          if (table === "subscription_plans") {
            return Promise.resolve({
              data: [
                {
                  id: "plan-starter",
                  slug: "starter",
                  name: "Starter",
                  description: "Starter plan",
                  monthly_price_subunits: 0,
                  annual_price_subunits: 0,
                  currency: "INR",
                  is_public: true,
                  is_active: true,
                  is_custom_starting_at: false,
                  sort_order: 1,
                  features: [],
                  entitlements: {},
                },
                {
                  id: "plan-pro",
                  slug: "professional",
                  name: "Professional",
                  description: "Pro plan",
                  monthly_price_subunits: 49900,
                  annual_price_subunits: 499000,
                  currency: "INR",
                  is_public: true,
                  is_active: true,
                  is_custom_starting_at: false,
                  sort_order: 2,
                  features: [],
                  entitlements: { custom_branding: true },
                },
              ],
              error: null,
            }).then(resolve);
          }
          if (table === "subscription_invoices") {
            return Promise.resolve({
              data: [
                {
                  id: "inv-1",
                  invoice_number: "SW-INV-001",
                  business_id: BIZ_ID,
                  subscription_id: "sub-1",
                  plan_id: "plan-pro",
                  billing_interval: "monthly",
                  amount_subunits: 49900,
                  currency: "INR",
                  status: "open",
                  issued_at: "2026-12-20T00:00:00Z",
                  paid_at: null,
                  period_start: null,
                  period_end: null,
                },
              ],
              error: null,
            }).then(resolve);
          }
          if (table === "referral_conversions") {
            return Promise.resolve({
              data: [
                {
                  id: "conv-1",
                  referral_code: "AUDIT2026",
                  status: "converted",
                  activated_at: "2026-12-10T00:00:00Z",
                  converted_at: "2026-12-15T00:00:00Z",
                  created_at: "2026-12-10T00:00:00Z",
                },
              ],
              error: null,
            }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null, count: 1 }).then(resolve);
        },
      };
      return chain;
    },
  };
}

test("Financial APIs enforce Owner-only before admin-client creation or financial queries and set private, no-store", async () => {
  const routes = [
    "src/app/api/v1/businesses/[businessId]/payments/route.ts",
    "src/app/api/v1/businesses/[businessId]/subscription/route.ts",
    "src/app/api/v1/businesses/[businessId]/referrals/route.ts",
  ];

  // Unauthenticated -> 401, Staff -> 403, Non-member Customer -> 403, Non-member Admin -> 403
  const deniedScenarios = [
    {
      label: "unauthenticated",
      roleCfg: { authenticated: false, isMember: false },
      expectedStatus: 401,
      bizId: BIZ_ID,
    },
    {
      label: "staff",
      roleCfg: { authenticated: true, isMember: true, membershipRole: "staff" },
      expectedStatus: 403,
      bizId: BIZ_ID,
    },
    {
      label: "customer / cross-business",
      roleCfg: { authenticated: true, isMember: false },
      expectedStatus: 403,
      bizId: OTHER_BIZ_ID,
    },
    {
      label: "platform admin (non-member)",
      roleCfg: {
        authenticated: true,
        isMember: false,
        platformRole: "admin",
      },
      expectedStatus: 403,
      bizId: BIZ_ID,
    },
  ];

  for (const routePath of routes) {
    for (const scenario of deniedScenarios) {
      let adminClientCalls = 0;
      const adminTables = [];
      const { guards } = buildGuardsWithRole(scenario.roleCfg);
      const route = loadTsModule(routePath, {
        "next/server": nextServerMock,
        "@/lib/api-response": apiResponse,
        "@/lib/auth/guards": guards,
        "@/lib/supabase/admin": {
          createSupabaseAdminClient: () => {
            adminClientCalls += 1;
            return makeAdminFinancialMock((t) => adminTables.push(t));
          },
        },
        "@/schemas/server-env": {
          isRazorpayPaymentsEnabled: () => false,
          isSubscriptionBillingEnabled: () => false,
        },
      });

      const res = await route.GET(
        { nextUrl: new URL(`https://slotwise-staging.vercel.app/api/v1/businesses/${scenario.bizId}`) },
        { params: Promise.resolve({ businessId: scenario.bizId }) },
      );
      assert.equal(
        res.status,
        scenario.expectedStatus,
        `${routePath} expected ${scenario.expectedStatus} for ${scenario.label}`,
      );
      assert.equal(
        res.headers.get("cache-control"),
        "private, no-store",
        `${routePath} must return private, no-store for ${scenario.label}`,
      );
      assert.equal(
        adminClientCalls,
        0,
        `${routePath} must not construct admin client on ${scenario.label} denial`,
      );
      assert.equal(adminTables.length, 0);
    }

    // Owner -> 200 + private, no-store + financial payloads intact
    const ownerAdminTables = [];
    const { guards: ownerGuards } = buildGuardsWithRole({
      userId: "owner-1",
      authenticated: true,
      isMember: true,
      membershipRole: "owner",
    });
    const ownerRoute = loadTsModule(routePath, {
      "next/server": nextServerMock,
      "@/lib/api-response": apiResponse,
      "@/lib/auth/guards": ownerGuards,
      "@/lib/supabase/admin": {
        createSupabaseAdminClient: () =>
          makeAdminFinancialMock((t) => ownerAdminTables.push(t)),
      },
      "@/schemas/server-env": {
        isRazorpayPaymentsEnabled: () => false,
        isSubscriptionBillingEnabled: () => false,
      },
    });
    const okRes = await ownerRoute.GET(
      { nextUrl: new URL(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}`) },
      { params: Promise.resolve({ businessId: BIZ_ID }) },
    );
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get("cache-control"), "private, no-store");
    const json = await okRes.json();
    if (routePath.endsWith("/payments/route.ts")) {
      assert.equal(json.data.orders.length, 1);
      assert.equal(json.data.refundAttempts.length, 1);
    } else if (routePath.endsWith("/subscription/route.ts")) {
      assert.equal(json.data.invoices[0].invoice_number, "SW-INV-001");
    } else if (routePath.endsWith("/referrals/route.ts")) {
      assert.equal(json.data.referral.referral_code, "AUDIT2026");
      assert.equal(json.data.conversions.length, 1);
    }
  }
});

test("Operational analytics exclude payment_orders and price_snapshot for Staff while preserving full revenue analytics for Owners", async () => {
  const queriedTables = [];
  const selectedColsByTable = [];

  const mockClient = {
    from: (table) => {
      queriedTables.push(table);
      const chain = {
        select: (cols) => {
          selectedColsByTable.push({ table, cols });
          return chain;
        },
        eq: () => chain,
        order: () => chain,
        limit: async () => {
          if (table === "appointments") {
            return {
              data: [
                {
                  id: "apt-1",
                  customer_id: "cust-1",
                  customer_email: "c1@example.invalid",
                  service_name_snapshot: "Consultation",
                  price_snapshot: 500,
                  currency_snapshot: "INR",
                  start_at: new Date().toISOString(),
                  status: "completed",
                  payment_required: true,
                  checkin_token: "tok-1",
                },
                {
                  id: "apt-2",
                  customer_id: "cust-1",
                  customer_email: "c1@example.invalid",
                  service_name_snapshot: "Consultation",
                  price_snapshot: 500,
                  currency_snapshot: "INR",
                  start_at: new Date(Date.now() + 86400_000).toISOString(),
                  status: "confirmed",
                  payment_required: false,
                  checkin_token: "tok-2",
                },
              ],
              error: null,
            };
          }
          if (table === "payment_orders") {
            return {
              data: [
                {
                  id: "po-1",
                  appointment_id: "apt-1",
                  status: "captured",
                  captured_amount_subunits: 50000,
                  currency: "INR",
                  captured_currency: "INR",
                  refund_status: "none",
                  refund_amount_subunits: 0,
                  created_at: new Date().toISOString(),
                },
              ],
              error: null,
            };
          }
          return { data: [], error: null };
        },
      };
      return chain;
    },
  };

  const analytics = loadTsModule("src/lib/subscriptions/analytics.ts", {
    "@/schemas/server-env": { isSubscriptionBillingEnabled: () => false },
  });

  // 1. Staff operational analytics: never queries payment_orders, never selects price_snapshot, returns revenue: null
  const staffRes = await analytics.loadBusinessOperationalAnalytics(mockClient, BIZ_ID);
  assert.deepEqual(queriedTables, ["appointments"]);
  assert.equal(
    selectedColsByTable.some((s) => s.cols.includes("price_snapshot")),
    false,
    "Operational loader must not select price_snapshot",
  );
  assert.equal(staffRes.totalAppointments, 2);
  assert.equal(staffRes.completedAppointments, 1);
  assert.equal(staffRes.upcomingAppointments, 1);
  assert.equal(staffRes.repeatCustomers, 1);
  assert.equal(staffRes.revenue, null);
  assert.deepEqual(staffRes.servicePopularity, [
    { serviceName: "Consultation", bookings: 2, completed: 1 },
  ]);

  // 2. Owner enhanced analytics: includes payment_orders & full revenue summary
  queriedTables.length = 0;
  selectedColsByTable.length = 0;
  const ownerRes = await analytics.loadBusinessEnhancedAnalytics(mockClient, BIZ_ID);
  assert.deepEqual(queriedTables, ["appointments", "payment_orders"]);
  assert.equal(ownerRes.revenue?.bookedRevenueSubunits, 100000);
  assert.equal(ownerRes.revenue?.collectedRevenueSubunits, 50000);
  assert.equal(ownerRes.servicePopularity[0].bookedAmountSubunits, 100000);
});

test("Billing, Dashboard Overview, Settings, and Shell enforce Owner-only separation on the server and hide financial UI from Staff", () => {
  const billingSrc = fs.readFileSync(
    path.join(ROOT, "src/app/dashboard/[businessId]/billing/page.tsx"),
    "utf8",
  );
  const overviewPageSrc = fs.readFileSync(
    path.join(ROOT, "src/app/dashboard/[businessId]/page.tsx"),
    "utf8",
  );
  const settingsPageSrc = fs.readFileSync(
    path.join(ROOT, "src/app/dashboard/[businessId]/settings/page.tsx"),
    "utf8",
  );
  const shellSrc = fs.readFileSync(
    path.join(ROOT, "src/components/dashboard/dashboard-shell.tsx"),
    "utf8",
  );
  const overviewCompSrc = fs.readFileSync(
    path.join(ROOT, "src/components/dashboard/business-overview.tsx"),
    "utf8",
  );
  const enhancedCompSrc = fs.readFileSync(
    path.join(ROOT, "src/components/dashboard/enhanced-analytics-section.tsx"),
    "utf8",
  );
  const dashIndexSrc = fs.readFileSync(
    path.join(ROOT, "src/app/dashboard/page.tsx"),
    "utf8",
  );

  // billing/page.tsx runs requireBusinessAccessPage(..., { requireOwner: true }) BEFORE createSupabaseAdminClient()
  const billingGuardIdx = billingSrc.indexOf("requireOwner: true");
  const billingAdminIdx = billingSrc.indexOf("createSupabaseAdminClient()");
  assert.ok(billingGuardIdx > 0 && billingAdminIdx > billingGuardIdx);

  // dashboard/[businessId]/page.tsx gates subscription overview & uses loadBusinessOperationalAnalytics for non-owners
  assert.match(overviewPageSrc, /const isOwner = membership\.role === "owner"/);
  assert.match(overviewPageSrc, /loadBusinessOperationalAnalytics/);
  assert.match(
    overviewPageSrc,
    /isOwner\s*\?\s*loadBusinessSubscriptionOverview[\s\S]*:\s*Promise\.resolve\(undefined\)/,
  );

  // settings/page.tsx gates subscription overview & RazorpayPaymentsPanel on isOwner
  assert.match(settingsPageSrc, /const isOwner = ctx\.membership\.role === "owner"/);
  assert.match(settingsPageSrc, /isOwner\s*\?\s*loadBusinessSubscriptionOverview/);
  assert.match(settingsPageSrc, /\{isOwner && \(\s*<RazorpayPaymentsPanel/);

  // UI guards
  assert.match(shellSrc, /ownerOnly:\s*true/);
  assert.match(overviewCompSrc, /isOwner && subscriptionOverview/);
  assert.match(enhancedCompSrc, /const showFinancials = Boolean\(isOwner && rev\)/);
  assert.match(dashIndexSrc, /m\.role === "owner"/);
});

const INVOICE_ID = "22222222-2222-4222-8222-222222222222";
const PAYMENT_ORDER_ID = "33333333-3333-4333-8333-333333333333";

function makeJsonRequest(urlPath, bodyObj, method = "POST") {
  const rawBody = bodyObj === undefined ? "" : typeof bodyObj === "string" ? bodyObj : JSON.stringify(bodyObj);
  return {
    method,
    headers: new Headers({ "x-forwarded-for": "198.51.100.24" }),
    nextUrl: new URL(`https://slotwise-staging.vercel.app${urlPath}`),
    text: async () => rawBody,
    json: async () => JSON.parse(rawBody),
  };
}

test("Financial mutation APIs enforce Owner-only access and return private, no-store on all success and error responses", async () => {
  const mutationSpecs = [
    {
      name: "subscription/cancel",
      routePath: "src/app/api/v1/businesses/[businessId]/subscription/cancel/route.ts",
      method: "POST",
      invoke: (mod, req) => mod.POST(req, { params: Promise.resolve({ businessId: BIZ_ID }) }),
      okReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/subscription/cancel`, { immediate: false, reason: "Testing" }),
      badReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/subscription/cancel`, "{bad-json"),
      okStatus: 200,
    },
    {
      name: "subscription/change-plan",
      routePath: "src/app/api/v1/businesses/[businessId]/subscription/change-plan/route.ts",
      method: "POST",
      invoke: (mod, req) => mod.POST(req, { params: Promise.resolve({ businessId: BIZ_ID }) }),
      okReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/subscription/change-plan`, { planSlug: "professional", billingInterval: "monthly" }),
      badReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/subscription/change-plan`, { planSlug: "INVALID!" }),
      okStatus: 200,
    },
    {
      name: "subscription/reactivate",
      routePath: "src/app/api/v1/businesses/[businessId]/subscription/reactivate/route.ts",
      method: "POST",
      invoke: (mod, req) => mod.POST(req, { params: Promise.resolve({ businessId: BIZ_ID }) }),
      okReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/subscription/reactivate`, undefined),
      badReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/subscription/reactivate`, undefined),
      okStatus: 200,
      forceConflict: true,
    },
    {
      name: "subscription/trial",
      routePath: "src/app/api/v1/businesses/[businessId]/subscription/trial/route.ts",
      method: "POST",
      invoke: (mod, req) => mod.POST(req, { params: Promise.resolve({ businessId: BIZ_ID }) }),
      okReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/subscription/trial`, undefined),
      badReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/subscription/trial`, undefined),
      okStatus: 201,
      forceConflict: true,
    },
    {
      name: "subscription/invoices/[invoiceId]/cancel",
      routePath: "src/app/api/v1/businesses/[businessId]/subscription/invoices/[invoiceId]/cancel/route.ts",
      method: "POST",
      invoke: (mod, req, invId = INVOICE_ID) =>
        mod.POST(req, { params: Promise.resolve({ businessId: BIZ_ID, invoiceId: invId }) }),
      okReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/subscription/invoices/${INVOICE_ID}/cancel`, { reason: "Changed mind" }),
      badReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/subscription/invoices/not-a-uuid/cancel`, { reason: "Changed mind" }),
      badParams: ["not-a-uuid"],
      okStatus: 200,
    },
    {
      name: "payments/[paymentOrderId]/refund",
      routePath: "src/app/api/v1/businesses/[businessId]/payments/[paymentOrderId]/refund/route.ts",
      method: "POST",
      invoke: (mod, req, orderId = PAYMENT_ORDER_ID) =>
        mod.POST(req, { params: Promise.resolve({ businessId: BIZ_ID, paymentOrderId: orderId }) }),
      okReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/payments/${PAYMENT_ORDER_ID}/refund`, { reason: "Customer request" }),
      badReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/payments/${PAYMENT_ORDER_ID}/refund`, { reason: "x" }),
      okStatus: 200,
      hasFeatureFlag: true,
    },
    {
      name: "payments/oauth/connect",
      routePath: "src/app/api/v1/businesses/[businessId]/payments/oauth/connect/route.ts",
      method: "GET",
      invoke: (mod, req) => mod.GET(req, { params: Promise.resolve({ businessId: BIZ_ID }) }),
      okReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/payments/oauth/connect`, undefined, "GET"),
      badReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/payments/oauth/connect`, undefined, "GET"),
      okStatus: 200,
      hasFeatureFlag: true,
      forceThrowOnErrorTest: true,
    },
    {
      name: "payments/oauth/disconnect",
      routePath: "src/app/api/v1/businesses/[businessId]/payments/oauth/disconnect/route.ts",
      method: "POST",
      invoke: (mod, req) => mod.POST(req, { params: Promise.resolve({ businessId: BIZ_ID }) }),
      okReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/payments/oauth/disconnect`, undefined),
      badReq: () => makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/payments/oauth/disconnect`, undefined),
      okStatus: 200,
      hasFeatureFlag: true,
      forceThrowOnErrorTest: true,
    },
  ];

  function loadMutationRoute(spec, roleCfg, opts = {}) {
    let adminCalls = 0;
    let serviceCalls = 0;
    const { guards } = buildGuardsWithRole(roleCfg);
    const rateLimitErrorRes = new MockNextResponse(
      { error: { code: "RATE_LIMITED", message: "Limited" } },
      { status: 429, headers: { "Cache-Control": "no-store" } },
    );
    const disabledRes = opts.paymentsDisabled
      ? new MockNextResponse(
          { error: { code: "INTERNAL_ERROR", message: "Disabled" } },
          { status: 503 },
        )
      : null;

    const mod = loadTsModule(spec.routePath, {
      "next/server": nextServerMock,
      "@/lib/api-response": apiResponse,
      "@/lib/auth/guards": guards,
      "@/lib/supabase/admin": {
        createSupabaseAdminClient: () => {
          adminCalls += 1;
          return makeAdminFinancialMock(() => {});
        },
      },
      "@/lib/auth/rate-limit": {
        resolveRequiredClientIp: () => ({ ip: "198.51.100.24", ipHash: "hash123", errorResponse: null }),
        enforceRateLimits: async () =>
          opts.rateLimited ? { allowed: false, response: rateLimitErrorRes } : { allowed: true, response: null },
      },
      "@/app/api/v1/payments/feature": {
        ensureRazorpayPaymentsEnabledResponse: () => disabledRes,
      },
      "@/lib/subscriptions/lifecycle": {
        cancelBusinessSubscription: async () => {
          serviceCalls += 1;
          if (opts.shouldThrow) throw new Error("boom");
          return { cancelled: true };
        },
        changeBusinessSubscriptionPlan: async () => {
          serviceCalls += 1;
          if (opts.shouldThrow) throw new Error("boom");
          return { changed: true };
        },
        reactivateBusinessSubscription: async () => {
          serviceCalls += 1;
          if (opts.shouldThrow) throw new Error("boom");
          return { reactivated: !opts.conflict };
        },
        startBusinessTrial: async () => {
          serviceCalls += 1;
          if (opts.shouldThrow) throw new Error("boom");
          return opts.conflict
            ? { started: false, reason: "owner_trial_already_used" }
            : { started: true };
        },
        cancelPendingSubscriptionInvoice: async () => {
          serviceCalls += 1;
          if (opts.shouldThrow) throw new Error("boom");
          return { cancelled: true };
        },
      },
      "@/lib/payments/refund-service": {
        initiateBusinessOrderRefund: async () => {
          serviceCalls += 1;
          if (opts.shouldThrow) throw new Error("boom");
          return { id: "rf-1", status: "refund_initiated" };
        },
      },
      "@/lib/payments/types": {
        asPaymentAdminBridge: (client) => client,
      },
      "@/lib/payments/oauth-service": {
        asPaymentAdminBridge: (client) => client,
        initiateBusinessRazorpayOAuth: () => {
          serviceCalls += 1;
          if (opts.shouldThrow) throw new Error("boom");
          return {
            authorizeUrl: "https://auth.razorpay.example/authorize?state=signed",
            nonce: "test-oauth-nonce-123",
            maxAgeSeconds: 600,
          };
        },
        disconnectBusinessRazorpayAccount: async () => {
          serviceCalls += 1;
          if (opts.shouldThrow) throw new Error("boom");
          return { disconnected: true };
        },
      },
    });
    return { mod, getAdminCalls: () => adminCalls, getServiceCalls: () => serviceCalls };
  }

  for (const spec of mutationSpecs) {
    // 1. Staff denied with 403 + private, no-store + 0 admin/service calls
    const staffCtx = loadMutationRoute(spec, {
      authenticated: true,
      isMember: true,
      membershipRole: "staff",
    });
    const staffRes = await spec.invoke(staffCtx.mod, spec.okReq());
    assert.equal(staffRes.status, 403, `${spec.name} must deny Staff with 403`);
    assert.equal(staffRes.headers.get("cache-control"), "private, no-store");
    assert.equal(staffCtx.getAdminCalls(), 0);
    assert.equal(staffCtx.getServiceCalls(), 0);

    // 2. Unauthenticated denied with 401 + private, no-store
    const anonCtx = loadMutationRoute(spec, { authenticated: false, isMember: false });
    const anonRes = await spec.invoke(anonCtx.mod, spec.okReq());
    assert.equal(anonRes.status, 401, `${spec.name} must deny unauthenticated callers with 401`);
    assert.equal(anonRes.headers.get("cache-control"), "private, no-store");

    // 3. Owner success -> 200/201 + private, no-store
    const ownerCtx = loadMutationRoute(spec, {
      userId: "owner-1",
      authenticated: true,
      isMember: true,
      membershipRole: "owner",
    });
    const okRes = await spec.invoke(ownerCtx.mod, spec.okReq());
    assert.equal(okRes.status, spec.okStatus, `${spec.name} owner success status mismatch`);
    assert.equal(okRes.headers.get("cache-control"), "private, no-store");
    assert.equal(ownerCtx.getServiceCalls(), 1);

    // 4. Owner error paths -> private, no-store
    const errCtx = loadMutationRoute(
      spec,
      {
        userId: "owner-1",
        authenticated: true,
        isMember: true,
        membershipRole: "owner",
      },
      {
        conflict: Boolean(spec.forceConflict),
        shouldThrow: Boolean(spec.forceThrowOnErrorTest),
      },
    );
    const errRes = await spec.invoke(
      errCtx.mod,
      spec.badReq(),
      ...(spec.badParams ?? []),
    );
    assert.ok(errRes.status >= 400, `${spec.name} expected 4xx/5xx error response`);
    assert.equal(
      errRes.headers.get("cache-control"),
      "private, no-store",
      `${spec.name} error response must set private, no-store`,
    );

    if (spec.hasFeatureFlag) {
      const disabledCtx = loadMutationRoute(
        spec,
        { authenticated: true, isMember: true, membershipRole: "staff" },
        { paymentsDisabled: true },
      );
      const disabledRes = await spec.invoke(disabledCtx.mod, spec.okReq());
      assert.equal(disabledRes.status, 503);
      assert.equal(disabledRes.headers.get("cache-control"), "private, no-store");
    }
  }

  // OAuth connect redirect=1 returns 302 with Cache-Control: private, no-store
  const oauthConnectCtx = loadMutationRoute(mutationSpecs[6], {
    userId: "owner-1",
    authenticated: true,
    isMember: true,
    membershipRole: "owner",
  });
  const redirectRes = await oauthConnectCtx.mod.GET(
    makeJsonRequest(`/api/v1/businesses/${BIZ_ID}/payments/oauth/connect?redirect=1`, undefined, "GET"),
    { params: Promise.resolve({ businessId: BIZ_ID }) },
  );
  assert.equal(redirectRes.status, 302);
  assert.equal(redirectRes.headers.get("cache-control"), "private, no-store");
  assert.match(redirectRes.headers.get("location") ?? "", /^https:\/\/auth\.razorpay\.example\//);
});

test("Single-membership /dashboard redirect strips Billing deep-link for Staff while preserving it for Owners", async () => {
  class RedirectSignal extends Error {
    constructor(location) {
      super(`REDIRECT:${location}`);
      this.location = location;
    }
  }

  async function runDashboardRedirect({ role, query }) {
    const dashboardPageMod = loadTsModule("src/app/dashboard/page.tsx", {
      "next/navigation": {
        redirect: (url) => {
          throw new RedirectSignal(url);
        },
      },
      "@/lib/auth/guards": {
        requireAuthenticatedPage: async () => ({
          user: { id: `${role}-user`, email: `${role}@slotwise.invalid` },
          isPlatformAdmin: false,
          memberships: [
            {
              id: "mem-1",
              business_id: BIZ_ID,
              user_id: `${role}-user`,
              role,
              display_name: role,
              is_active: true,
              business: {
                id: BIZ_ID,
                name: "Audit Clinic",
                slug: "audit-clinic",
                status: "active",
                is_published: true,
                timezone: "Asia/Kolkata",
              },
            },
          ],
        }),
      },
      "@/components/layout/site-header": { SiteHeader: () => null },
      "@/components/layout/site-footer": { SiteFooter: () => null },
      "@/components/ui/badge": { Badge: () => null },
      "@/components/ui/button": { Button: () => null },
      "@/components/ui/card": {
        Card: () => null,
        CardContent: () => null,
        CardDescription: () => null,
        CardFooter: () => null,
        CardHeader: () => null,
        CardTitle: () => null,
      },
      "@/components/ui/empty-state": { EmptyState: () => null },
    });

    const pageTree = dashboardPageMod.default({
      searchParams: Promise.resolve(query),
    });
    const suspenseEl = pageTree.props.children[1].props.children;
    const contentEl = suspenseEl.props.children;
    try {
      await contentEl.type(contentEl.props);
      return null;
    } catch (err) {
      if (err instanceof RedirectSignal) {
        return err.location;
      }
      throw err;
    }
  }

  assert.equal(
    await runDashboardRedirect({
      role: "staff",
      query: { plan: "professional", interval: "annual" },
    }),
    `/dashboard/${BIZ_ID}`,
  );
  assert.equal(
    await runDashboardRedirect({
      role: "staff",
      query: { plan: "starter" },
    }),
    `/dashboard/${BIZ_ID}`,
  );
  assert.equal(
    await runDashboardRedirect({
      role: "owner",
      query: { plan: "professional", interval: "annual" },
    }),
    `/dashboard/${BIZ_ID}/billing?plan=professional&interval=annual`,
  );
  assert.equal(
    await runDashboardRedirect({
      role: "owner",
      query: { plan: "starter" },
    }),
    `/dashboard/${BIZ_ID}/billing?plan=starter`,
  );
});
