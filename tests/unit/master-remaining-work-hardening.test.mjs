import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const ROOT = process.cwd();

const BIZ_ID = "d29a5794-0e48-4aec-b0df-f491155409f0";
const OWNER_ID = "a0d17000-0000-4000-8000-000000000001";
const MEMBER_ID = "33333333-3333-4333-8333-333333333333";

function loadTsModule(relPath, mocks = {}, cache = new Map()) {
  const fullPath = path.join(ROOT, relPath);
  if (cache.has(fullPath)) {
    return cache.get(fullPath).exports;
  }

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
  cache.set(fullPath, mod);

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
          return loadTsModule(path.relative(ROOT, candidate), mocks, cache);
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
  }
  async json() {
    return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
  }
  static json(data, init = {}) {
    const headers = new Headers(init.headers);
    if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    return new MockNextResponse(data, { status: init.status ?? 200, headers });
  }
  static redirect(url, init = {}) {
    const status = typeof init === "number" ? init : (init.status ?? 307);
    const headers = new Headers(typeof init === "number" ? {} : init.headers);
    headers.set("location", String(url));
    return new MockNextResponse(null, { status, headers });
  }
}

function makeNextRequest(url, init = {}) {
  const req = new Request(url, init);
  req.nextUrl = new URL(url);
  return req;
}

test("Migration 20261231111915 restores is_published sync guard and hardens expiry/quotas", () => {
  const sql = fs.readFileSync(
    path.join(
      ROOT,
      "supabase/migrations/20261231111915_harden_publishing_entitlements_and_expiry.sql",
    ),
    "utf8",
  );

  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /new\.status = 'active'::public\.business_status and new\.is_published = true/);
  assert.match(sql, /and sp\.is_active = true\s+and sp\.is_public = true/);
  assert.match(sql, /due_fixed_periods as \(/);
  assert.match(sql, /bs\.current_period_end is null or bs\.current_period_end > v_now|v_sub\.current_period_end is null or v_sub\.current_period_end > v_now/);
  assert.doesNotMatch(sql, /\bdrop\s+table\b|\btruncate\b/i);
});

test("Team PATCH enforces staff seat quota on reactivation and invites escape ILIKE wildcards", async () => {
  let seatOverLimit = true;
  let currentActiveState = false;
  let updateExecuted = false;

  const teamRoute = loadTsModule("src/app/api/v1/businesses/[businessId]/team/[memberId]/route.ts", {
    "next/server": { NextResponse: MockNextResponse },
    "@/lib/auth/guards": {
      requireApiBusinessAccess: async () => ({
        user: { id: OWNER_ID },
        business: { id: BIZ_ID, owner_id: OWNER_ID, timezone: "Asia/Kolkata", status: "active" },
        supabase: {
          from: () => ({
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { id: MEMBER_ID, is_active: currentActiveState }, error: null }),
                }),
              }),
            }),
            update: () => {
              updateExecuted = true;
              return {
                eq: () => ({
                  eq: () => ({
                    select: () => ({
                      maybeSingle: async () => ({ data: { id: MEMBER_ID, is_active: true }, error: null }),
                    }),
                  }),
                }),
              };
            },
          }),
        },
        errorResponse: null,
      }),
    },
    "@/lib/supabase/admin": {
      createSupabaseAdminClient: () => ({
        from: () => ({ insert: async () => ({ error: null }) }),
      }),
    },
    "@/lib/subscriptions/entitlements": {
      loadBusinessSubscriptionOverview: async () => ({
        effectivePlan: { name: "Starter" },
        entitlements: { max_staff_members: 1 },
        usage: { activeStaffCount: seatOverLimit ? 1 : 0 },
        settings: { enforce_plan_limits: true },
      }),
      evaluateStaffSeatQuota: ({ activeStaffCount, entitlements, enforcePlanLimits }) => ({
        allowed: !enforcePlanLimits || activeStaffCount < entitlements.max_staff_members,
        limit: entitlements.max_staff_members,
      }),
    },
  });

  const ctx = { params: Promise.resolve({ businessId: BIZ_ID, memberId: MEMBER_ID }) };

  // Reactivating while at quota limit must fail closed with 403
  const blockedRes = await teamRoute.PATCH(
    makeNextRequest(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}/team/${MEMBER_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: true }),
    }),
    ctx,
  );
  assert.equal(blockedRes.status, 403);
  assert.equal(blockedRes.headers.get("cache-control"), "private, no-store");
  assert.equal(updateExecuted, false);

  // When under limit, reactivation succeeds with private, no-store
  seatOverLimit = false;
  const okRes = await teamRoute.PATCH(
    makeNextRequest(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}/team/${MEMBER_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: true }),
    }),
    ctx,
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("cache-control"), "private, no-store");
  assert.equal(updateExecuted, true);

  // Invites route escapes _ and % before ILIKE
  const ilikePatterns = [];
  const invitesRoute = loadTsModule("src/app/api/v1/businesses/[businessId]/invites/route.ts", {
    "next/server": { NextResponse: MockNextResponse, after: () => {} },
    "@/lib/auth/guards": {
      requireApiBusinessAccess: async () => ({
        user: { id: OWNER_ID },
        business: { id: BIZ_ID, owner_id: OWNER_ID, name: "Audit", timezone: "UTC", status: "active" },
        supabase: {
          from: (table) => {
            if (table === "staff_invites") {
              return {
                update: () => ({
                  eq: () => ({
                    ilike: (_col, pat) => {
                      ilikePatterns.push(pat);
                      return { eq: async () => ({ error: null }) };
                    },
                  }),
                }),
                insert: () => ({
                  select: () => ({
                    single: async () => ({
                      data: { id: "inv-1", email: "a_b@example.com", role: "staff", status: "pending", expires_at: new Date(Date.now() + 86400_000).toISOString(), created_at: new Date().toISOString() },
                      error: null,
                    }),
                  }),
                }),
              };
            }
            return { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) };
          },
        },
        errorResponse: null,
      }),
    },
    "@/lib/auth/rate-limit": {
      resolveRequiredClientIp: () => ({ ip: "203.0.113.10", ipHash: "ip_h" }),
      enforceRateLimits: async () => ({ allowed: true }),
    },
    "@/lib/notifications/booking-events": { flushPendingNotificationsSafely: async () => {} },
    "@/lib/notifications/outbox": { enqueueNotificationEvent: async () => {}, getAppBaseUrl: () => "https://slotwise-staging.vercel.app" },
    "@/lib/supabase/admin": {
      createSupabaseAdminClient: () => ({
        from: () => ({
          select: () => ({
            ilike: (_col, pat) => {
              ilikePatterns.push(pat);
              return { maybeSingle: async () => ({ data: null, error: null }) };
            },
          }),
          insert: async () => ({ error: null }),
        }),
      }),
    },
    "@/lib/subscriptions/entitlements": {
      loadBusinessSubscriptionOverview: async () => ({
        effectivePlan: { name: "Professional" },
        entitlements: { max_staff_members: 5 },
        usage: { activeStaffCount: 1 },
        settings: { enforce_plan_limits: true },
      }),
      evaluateStaffSeatQuota: () => ({ allowed: true, limit: 5 }),
    },
  });

  const inviteRes = await invitesRoute.POST(
    makeNextRequest(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}/invites`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "a_b@example.com", role: "staff" }),
    }),
    { params: Promise.resolve({ businessId: BIZ_ID }) },
  );
  assert.equal(inviteRes.status, 201);
  assert.deepEqual(ilikePatterns, ["a\\_b@example.com", "a\\_b@example.com"]);
});

test("Entitlements enforce active period expiration and local timezone month boundary", async () => {
  const ent = loadTsModule("src/lib/subscriptions/entitlements.ts");
  const starter = ent.FALLBACK_STARTER_PLAN;
  const pro = {
    ...starter,
    id: "pro-plan",
    slug: "professional",
    name: "Professional",
    entitlements: { ...starter.entitlements, max_staff_members: 5, automated_reminders: true },
  };
  const plansById = new Map([
    [starter.id, starter],
    [pro.id, pro],
  ]);

  const nowMs = Date.UTC(2026, 11, 31, 12, 0, 0);
  const expiredFixed = {
    id: "sub-1",
    business_id: BIZ_ID,
    owner_id: OWNER_ID,
    plan_id: pro.id,
    pending_plan_id: null,
    billing_interval: "monthly",
    status: "active",
    trial_starts_at: null,
    trial_ends_at: null,
    current_period_start: new Date(nowMs - 40 * 86400_000).toISOString(),
    current_period_end: new Date(nowMs - 1000).toISOString(),
    grace_ends_at: null,
    cancel_at_period_end: false,
    cancelled_at: null,
    expired_at: null,
    provider: "manual_admin",
    created_at: new Date(nowMs).toISOString(),
    updated_at: new Date(nowMs).toISOString(),
  };

  assert.equal(
    ent.resolveEffectivePlan({ subscription: expiredFixed, plansById, starterPlan: starter, nowMs }).effectivePlan.slug,
    "starter",
  );

  // Verify Asia/Kolkata Dec 2026 starts at 2026-11-30T18:30:00.000Z in loadBusinessSubscriptionOverview
  let capturedMonthGte = null;
  const mockAdmin = {
    from: (table) => ({
      select: () => {
        if (table === "appointments") {
          return {
            eq: () => ({
              gte: (_col, val) => {
                capturedMonthGte = val;
                return { neq: async () => ({ count: 2, error: null }) };
              },
            }),
          };
        }
        return {
          eq: () => ({
            eq: async () => ({ count: 0, error: null }),
            maybeSingle: async () => ({ data: null, error: null }),
            order: () => ({
              limit: async () => ({ data: [], error: null }),
              then: (resolve) => resolve({ data: [], error: null }),
            }),
          }),
        };
      },
    }),
  };

  await ent.loadBusinessSubscriptionOverview(mockAdmin, BIZ_ID, OWNER_ID, "Asia/Kolkata");
  assert.ok(capturedMonthGte && capturedMonthGte.endsWith(":30:00.000Z"), `Expected IST midnight offset, got ${capturedMonthGte}`);
});

test("Auth reset links use unique idempotency keys per request and Outbox ignores invalid replyTo", async () => {
  const sentKeys = [];
  const origEnv = { ...process.env };
  Object.assign(process.env, {
    NODE_ENV: "production",
    VERCEL: "1",
    VERCEL_ENV: "production",
    VERCEL_GIT_COMMIT_REF: "main",
    SLOTWISE_ENV: "production",
    NEXT_PUBLIC_APP_URL: "https://slotwise.example.com",
    NEXT_PUBLIC_SUPABASE_URL: "https://prod.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "pk_test",
    SUPABASE_SECRET_KEY: "sk_test",
    EMAIL_ISOLATION_MODE: "off",
    RESEND_API_KEY: "re_test_key",
    RESEND_FROM_EMAIL: "noreply@slotwise.example.com",
  });

  try {
    const resetRoute = loadTsModule("src/app/api/v1/auth/reset-password/route.ts", {
      "next/server": { NextResponse: MockNextResponse },
      "@/lib/auth/rate-limit": {
        resolveRequiredClientIp: () => ({ ip: "203.0.113.99", ipHash: "iph" }),
        hashRateLimitValue: () => "ehash",
        enforceRateLimits: async () => ({ allowed: true }),
      },
      "@/lib/supabase/admin": {
        createSupabaseAdminClient: () => ({
          auth: {
            admin: {
              generateLink: async () => ({
                data: { properties: { hashed_token: `tok_${sentKeys.length}` } },
                error: null,
              }),
            },
          },
        }),
      },
      "@/lib/supabase/server": {
        createSupabaseServerClient: async () => ({
          auth: { resetPasswordForEmail: async () => ({ error: null }) },
        }),
      },
      "@/lib/email/resend": {
        preflightEmailDelivery: () => ({ allowed: true, deliveryMode: "resend" }),
        sendEmailWithResend: async (input) => {
          sentKeys.push(input.idempotencyKey);
          return { ok: true, provider: "resend", messageId: "msg_1" };
        },
      },
    });

    for (let i = 0; i < 2; i++) {
      const res = await resetRoute.POST(
        makeNextRequest("https://slotwise.example.com/api/v1/auth/reset-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "user@example.com" }),
        }),
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
    }
    assert.equal(sentKeys.length, 2);
    assert.notEqual(sentKeys[0], sentKeys[1]);
  } finally {
    for (const k of Object.keys(process.env)) {
      if (!(k in origEnv)) delete process.env[k];
    }
    Object.assign(process.env, origEnv);
  }

  // Outbox drops malformed replyTo instead of failing valid recipient delivery
  const sendCalls = [];
  const outbox = loadTsModule("src/lib/notifications/outbox.ts", {
    "@/lib/email/resend": {
      isValidEmailAddress: (v) => typeof v === "string" && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v.trim()),
      sendEmailWithResend: async (input) => {
        sendCalls.push(input);
        return { ok: true, provider: "resend", messageId: "m1" };
      },
    },
  });

  const admin = {
    rpc: async () => ({
      data: [
        {
          id: 1,
          idempotency_key: "booking_confirmed:apt-1",
          recipient_email: "customer@example.com",
          template_name: "booking_confirmed",
          payload: {
            appointmentId: "apt-1",
            businessId: BIZ_ID,
            businessEmail: "Invalid <not-an-email>",
            customerEmail: "customer@example.com",
            bookingCode: "SW-1001",
            serviceName: "Checkup",
            startAt: new Date(Date.now() + 86400_000).toISOString(),
            timezone: "UTC",
            status: "confirmed",
          },
          attempts: 1,
        },
      ],
      error: null,
    }),
    from: (table) => {
      if (table === "appointments") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "apt-1",
                  status: "confirmed",
                  booking_code: "SW-1001",
                  checkin_token: null,
                  service_name_snapshot: "Checkup",
                  price_snapshot: 0,
                  currency_snapshot: "INR",
                  start_at: new Date(Date.now() + 86400_000).toISOString(),
                  end_at: new Date(Date.now() + 88200_000).toISOString(),
                  customer_name: "Alex",
                  customer_email: "customer@example.com",
                  customer_phone: "+15551234567",
                  cancellation_reason: null,
                  notes: null,
                  business_id: BIZ_ID,
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "businesses") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { name: "Clinic", slug: "clinic", email: "bad <address>", phone: null, address_line1: null, city: null, state: null, timezone: "UTC", logo_url: null },
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        update: () => ({ eq: async () => ({ error: null }) }),
        insert: async () => ({ error: null }),
      };
    },
  };

  const summary = await outbox.processNotificationOutbox({ adminClient: admin, appUrl: "https://slotwise-staging.vercel.app" });
  assert.equal(summary.sent, 1);
  assert.equal(sendCalls[0].replyTo, undefined);
});

test("Hardened UX, SEO, error boundaries, and availability source guards exist", () => {
  for (const rel of [
    "src/app/not-found.tsx",
    "src/app/error.tsx",
    "src/app/robots.ts",
    "src/app/sitemap.ts",
  ]) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), true, `Missing ${rel}`);
  }

  const passPage = fs.readFileSync(path.join(ROOT, "src/app/bookings/[checkinToken]/page.tsx"), "utf8");
  assert.match(passPage, /index:\s*false[\s\S]*follow:\s*false/);

  const availRoute = fs.readFileSync(path.join(ROOT, "src/app/api/v1/businesses/[businessId]/availability/route.ts"), "utf8");
  assert.match(availRoute, /requireApiBusinessAccess\(slugOrId,\s*\{[\s\S]*requireActiveBusiness:\s*true/);
  assert.match(availRoute, /apiPrivateSuccess/);

  const checkoutRoute = fs.readFileSync(path.join(ROOT, "src/app/api/v1/payments/checkout/route.ts"), "utf8");
  assert.match(checkoutRoute, /evaluateMonthlyAppointmentQuota/);

  const bookingWidget = fs.readFileSync(path.join(ROOT, "src/components/storefront/booking-widget.tsx"), "utf8");
  assert.match(bookingWidget, /if\s*\(\s*step === "schedule"\s*\)/);
  assert.match(bookingWidget, /prev === "details" \|\| prev === "review" \? "schedule" : prev/);

  const dirSearch = fs.readFileSync(path.join(ROOT, "src/components/directory/directory-search-bar.tsx"), "utf8");
  assert.match(dirSearch, /setQuery\(initialQuery\)/);

  const apptMgr = fs.readFileSync(path.join(ROOT, "src/components/dashboard/appointments-manager.tsx"), "utf8");
  assert.match(apptMgr, /getLocalIsoDate\(timezone,\s*new Date\(apt\.start_at\)\)/);
  assert.match(apptMgr, /AbortController/);

  const storefrontView = fs.readFileSync(path.join(ROOT, "src/components/storefront/storefront-view.tsx"), "utf8");
  assert.match(storefrontView, /--primary-foreground/);
});

test("Private business and invite API routes consistently emit Cache-Control: private, no-store", async () => {
  const privateRoutes = [
    "src/app/api/v1/businesses/route.ts",
    "src/app/api/v1/businesses/[businessId]/overview/route.ts",
    "src/app/api/v1/businesses/[businessId]/settings/route.ts",
    "src/app/api/v1/businesses/[businessId]/hours/route.ts",
    "src/app/api/v1/businesses/[businessId]/closures/route.ts",
    "src/app/api/v1/businesses/[businessId]/closures/[closureId]/route.ts",
    "src/app/api/v1/businesses/[businessId]/services/route.ts",
    "src/app/api/v1/businesses/[businessId]/services/[serviceId]/route.ts",
    "src/app/api/v1/businesses/[businessId]/team/route.ts",
    "src/app/api/v1/businesses/[businessId]/team/[memberId]/route.ts",
    "src/app/api/v1/businesses/[businessId]/invites/route.ts",
    "src/app/api/v1/businesses/[businessId]/invites/[inviteId]/route.ts",
    "src/app/api/v1/businesses/[businessId]/media/route.ts",
    "src/app/api/v1/businesses/[businessId]/appointments/[appointmentId]/status/route.ts",
    "src/app/api/v1/businesses/[businessId]/appointments/[appointmentId]/reschedule/route.ts",
    "src/app/api/v1/invites/accept/route.ts",
  ];

  for (const rel of privateRoutes) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.doesNotMatch(src, /\bapiSuccess\(/, `${rel} must use apiPrivateSuccess`);
    assert.doesNotMatch(src, /\bapiError\(/, `${rel} must use apiPrivateError`);
    assert.doesNotMatch(src, /\bNextResponse\.json\(/, `${rel} must not use raw NextResponse.json`);
  }

  // Runtime check on /api/v1/businesses (unauthenticated fallback + invalid JSON)
  const businessesRoute = loadTsModule("src/app/api/v1/businesses/route.ts", {
    "@/lib/auth/guards": {
      requireApiUser: async () => ({ user: null, supabase: {}, errorResponse: null }),
      isUserEmailVerified: () => true,
    },
    "@/lib/auth/rate-limit": {
      resolveRequiredClientIp: () => ({ ip: "203.0.113.10", ipHash: "ip_h" }),
      enforceRateLimits: async () => ({ allowed: true }),
      createRateLimitResponse: () => MockNextResponse.json({}, { status: 429 }),
    },
    "@/lib/supabase/admin": { createSupabaseAdminClient: () => ({}) },
    "@/lib/subscriptions/referrals": { attributeBusinessReferral: async () => ({ attributed: false, reason: null }) },
  });
  const unauthBiz = await businessesRoute.POST(
    new Request("https://slotwise-staging.vercel.app/api/v1/businesses", { method: "POST" }),
  );
  assert.equal(unauthBiz.status, 401);
  assert.equal(unauthBiz.headers.get("cache-control"), "private, no-store");
  assert.equal((await unauthBiz.json()).error.code, "UNAUTHORIZED");

  // Runtime check on /api/v1/plans (no-store header without redundant JSON re-parse)
  const plansRoute = loadTsModule("src/app/api/v1/plans/route.ts", {
    "@/lib/supabase/server": {
      createSupabaseServerClient: async () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: async () => ({
                  data: [
                    {
                      id: "p1",
                      slug: "starter",
                      name: "Starter",
                      description: "Free",
                      monthly_price_subunits: 0,
                      annual_price_subunits: 0,
                      max_staff_members: 1,
                      max_services: 3,
                      max_monthly_appointments: 50,
                      analytics_tier: "basic",
                      custom_branding: false,
                      automated_reminders: false,
                      priority_support: false,
                      is_public: true,
                      is_active: true,
                      sort_order: 1,
                    },
                  ],
                  error: null,
                }),
              }),
              maybeSingle: async () => ({
                data: { default_trial_days: 14, grace_period_days: 3, enforce_plan_limits: false },
                error: null,
              }),
            }),
          }),
        }),
      }),
    },
  });
  const plansRes = await plansRoute.GET();
  assert.equal(plansRes.status, 200);
  assert.equal(plansRes.headers.get("cache-control"), "no-store");
  const plansJson = await plansRes.json();
  assert.equal(plansJson.data.schemaReady, true);
  assert.equal(plansJson.data.plans[0].slug, "starter");
});
