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
const STAFF_ID = "a0d17000-0000-4000-8000-000000000002";
const CUSTOMER_ID = "a0d17000-0000-4000-8000-000000000003";
const INVOICE_ID = "11111111-1111-4111-8111-111111111111";
const ORDER_ID = "22222222-2222-4222-8222-222222222222";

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
          const candidateRel = path.relative(ROOT, candidate);
          return loadTsModule(candidateRel, mocks, cache);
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
      set: (cookie) => this._cookies.set(cookie.name, cookie),
      get: (name) => this._cookies.get(name),
    };
  }

  async json() {
    return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
  }

  static json(data, init = {}) {
    const headers = new Headers(init.headers);
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    return new MockNextResponse(data, {
      status: init.status ?? 200,
      headers,
    });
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
  req.cookies = {
    get: () => undefined,
  };
  return req;
}

function withEnvAndBlockedNetwork(envOverrides, fn) {
  const prevEnv = { ...process.env };
  const prevFetch = globalThis.fetch;
  const networkCalls = [];

  globalThis.fetch = async (input, init) => {
    networkCalls.push({ url: String(input), method: init?.method ?? "GET" });
    throw new Error(`Unexpected outbound network call in unit test: ${String(input)}`);
  };

  for (const [key, val] of Object.entries(envOverrides)) {
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }

  return Promise.resolve()
    .then(() => fn(networkCalls))
    .finally(() => {
      globalThis.fetch = prevFetch;
      for (const key of Object.keys(process.env)) {
        if (!(key in prevEnv)) {
          delete process.env[key];
        }
      }
      for (const [key, val] of Object.entries(prevEnv)) {
        process.env[key] = val;
      }
    });
}

const STAGING_ENV_BASE = {
  NODE_ENV: "production",
  VERCEL: "1",
  VERCEL_ENV: "production",
  VERCEL_TARGET_ENV: "production",
  VERCEL_PROJECT_ID: "prj_mGanuxUq4I43mZ1mt8gzi6XSucCT",
  VERCEL_GIT_COMMIT_REF: "staging",
  VERCEL_URL: "slotwise-staging.vercel.app",
  VERCEL_PROJECT_PRODUCTION_URL: "slotwise-staging.vercel.app",
  NEXT_PUBLIC_APP_URL: "https://slotwise-staging.vercel.app",
  NEXT_PUBLIC_SUPABASE_URL: "https://osnbqmlbvivqtsnwtlla.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_staging_mock",
  SUPABASE_SECRET_KEY: "sb_secret_staging_mock",
  RESEND_API_KEY: "",
  RESEND_FROM_EMAIL: "",
  EMAIL_ISOLATION_MODE: "suppress",
  RAZORPAY_PAYMENTS_ENABLED: "false",
  SUBSCRIPTION_BILLING_ENABLED: "false",
};

function createAuthHarness() {
  const counters = {
    rateLimitCalls: 0,
    rateLimitRules: [],
    adminDbCalls: 0,
    generateLinkCalls: 0,
    getUserByIdCalls: 0,
    serverSignUpCalls: 0,
    serverResetCalls: 0,
    serverResendCalls: 0,
    preflightCalls: 0,
    sendEmailCalls: 0,
  };

  const realResend = loadTsModule("src/lib/email/resend.ts");
  const wrappedResend = {
    ...realResend,
    preflightEmailDelivery: (...args) => {
      counters.preflightCalls += 1;
      return realResend.preflightEmailDelivery(...args);
    },
    sendEmailWithResend: async (...args) => {
      counters.sendEmailCalls += 1;
      return realResend.sendEmailWithResend(...args);
    },
  };

  const adminMock = {
    from: () => {
      counters.adminDbCalls += 1;
      throw new Error("Unexpected admin DB query/write during suppressed/blocked auth flow");
    },
    rpc: () => {
      counters.adminDbCalls += 1;
      throw new Error("Unexpected admin RPC call");
    },
    auth: {
      admin: {
        generateLink: async () => {
          counters.generateLinkCalls += 1;
          throw new Error("generateLink must never run when email is suppressed or fail-closed");
        },
        getUserById: async () => {
          counters.getUserByIdCalls += 1;
          throw new Error("getUserById must never run when email is suppressed or fail-closed");
        },
      },
    },
  };

  const serverMock = {
    auth: {
      getUser: async () => ({ data: { user: null }, error: null }),
      signUp: async () => {
        counters.serverSignUpCalls += 1;
        throw new Error("supabase.auth.signUp must never run on staging");
      },
      resetPasswordForEmail: async () => {
        counters.serverResetCalls += 1;
        throw new Error("supabase.auth.resetPasswordForEmail must never run on staging");
      },
      resend: async () => {
        counters.serverResendCalls += 1;
        throw new Error("supabase.auth.resend must never run on staging");
      },
    },
  };

  const mocks = {
    "next/server": { NextResponse: MockNextResponse, connection: async () => {} },
    "@/lib/supabase/admin": { createSupabaseAdminClient: () => adminMock },
    "@/lib/supabase/server": { createSupabaseServerClient: async () => serverMock },
    "@/lib/email/resend": wrappedResend,
    "@/lib/auth/rate-limit": {
      resolveRequiredClientIp: () => ({ ip: "203.0.113.42", ipHash: "ip_hash_isolated" }),
      hashRateLimitValue: (value) => `hash_${String(value).toLowerCase()}`,
      enforceRateLimits: async (rules) => {
        counters.rateLimitCalls += 1;
        counters.rateLimitRules.push(...rules.map((r) => r.bucketKey));
        return { allowed: true, retryAfterSeconds: 0 };
      },
    },
  };

  const cache = new Map();
  const signupRoute = loadTsModule("src/app/api/v1/auth/signup/route.ts", mocks, cache);
  const resetRoute = loadTsModule("src/app/api/v1/auth/reset-password/route.ts", mocks, cache);
  const resendRoute = loadTsModule(
    "src/app/api/v1/auth/resend-verification/route.ts",
    mocks,
    cache,
  );

  const makePost = (pathUrl, body) =>
    makeNextRequest(`https://slotwise-staging.vercel.app${pathUrl}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-vercel-forwarded-for": "203.0.113.42",
      },
      body: JSON.stringify(body),
    });

  return {
    counters,
    realResend,
    signupRoute,
    resetRoute,
    resendRoute,
    makePost,
  };
}

test("Phase 2Q.25 (Phase B): Staging auth suppression blocks link generation, Resend, Supabase default email, and DB writes", async () => {
  await withEnvAndBlockedNetwork(STAGING_ENV_BASE, async (networkCalls) => {
    const h = createAuthHarness();
    assert.equal(h.realResend.detectEnvironmentClass(), "non_production");

    const signupRes = await h.signupRoute.POST(
      h.makePost("/api/v1/auth/signup", {
        fullName: "Isolated QA User",
        email: "qa-signup@invalid.example",
        password: "StrongPassword!2026",
        confirmPassword: "StrongPassword!2026",
      }),
    );
    assert.equal(signupRes.status, 200);
    const signupJson = await signupRes.json();
    assert.deepEqual(signupJson.data, {
      provider: "resend_isolated",
      verificationSent: false,
      suppressed: true,
    });

    const resetRes = await h.resetRoute.POST(
      h.makePost("/api/v1/auth/reset-password", {
        email: "qa-reset@invalid.example",
      }),
    );
    assert.equal(resetRes.status, 200);
    const resetJson = await resetRes.json();
    assert.deepEqual(resetJson.data, {
      provider: "resend_isolated",
      sent: true,
      suppressed: true,
    });

    const resendRes = await h.resendRoute.POST(
      h.makePost("/api/v1/auth/resend-verification", {
        email: "qa-resend@invalid.example",
      }),
    );
    assert.equal(resendRes.status, 200);
    const resendJson = await resendRes.json();
    assert.deepEqual(resendJson.data, {
      provider: "resend_isolated",
      sent: true,
      suppressed: true,
    });

    assert.equal(h.counters.preflightCalls, 3);
    assert.equal(h.counters.rateLimitCalls, 6);
    assert.equal(h.counters.generateLinkCalls, 0);
    assert.equal(h.counters.getUserByIdCalls, 0);
    assert.equal(h.counters.adminDbCalls, 0);
    assert.equal(h.counters.serverSignUpCalls, 0);
    assert.equal(h.counters.serverResetCalls, 0);
    assert.equal(h.counters.serverResendCalls, 0);
    assert.equal(h.counters.sendEmailCalls, 0);
    assert.equal(networkCalls.length, 0);
  });
});

test("Phase 2Q.25 (Phase B): Missing, invalid, or 'off' EMAIL_ISOLATION_MODE in non-production fails closed (503) before any link or email path", async () => {
  for (const modeValue of [undefined, "", "sandbox", "disabled", "true", "off"]) {
    await withEnvAndBlockedNetwork(
      { ...STAGING_ENV_BASE, EMAIL_ISOLATION_MODE: modeValue },
      async (networkCalls) => {
        const h = createAuthHarness();
        assert.equal(h.realResend.detectEnvironmentClass(), "non_production");

        const signupRes = await h.signupRoute.POST(
          h.makePost("/api/v1/auth/signup", {
            fullName: "Fail Closed User",
            email: "failclosed@invalid.example",
            password: "StrongPassword!2026",
            confirmPassword: "StrongPassword!2026",
          }),
        );
        assert.equal(signupRes.status, 503);

        const resetRes = await h.resetRoute.POST(
          h.makePost("/api/v1/auth/reset-password", {
            email: "failclosed@invalid.example",
          }),
        );
        assert.equal(resetRes.status, 503);

        const resendRes = await h.resendRoute.POST(
          h.makePost("/api/v1/auth/resend-verification", {
            email: "failclosed@invalid.example",
          }),
        );
        assert.equal(resendRes.status, 503);

        assert.equal(h.counters.preflightCalls, 3);
        assert.equal(h.counters.generateLinkCalls, 0);
        assert.equal(h.counters.adminDbCalls, 0);
        assert.equal(h.counters.serverSignUpCalls, 0);
        assert.equal(h.counters.serverResetCalls, 0);
        assert.equal(h.counters.serverResendCalls, 0);
        assert.equal(h.counters.sendEmailCalls, 0);
        assert.equal(networkCalls.length, 0);
      },
    );
  }
});

test("Phase 2Q.25 (Phase B): Non-production allowlist/redirect modes never fall back to Supabase default delivery when Resend is unconfigured", async () => {
  for (const cfg of [
    { EMAIL_ISOLATION_MODE: "allowlist", EMAIL_QA_ALLOWLIST: "qa@invalid.example" },
    { EMAIL_ISOLATION_MODE: "redirect", EMAIL_QA_REDIRECT_TO: "sink@invalid.example" },
  ]) {
    await withEnvAndBlockedNetwork({ ...STAGING_ENV_BASE, ...cfg }, async (networkCalls) => {
      const h = createAuthHarness();
      const signupRes = await h.signupRoute.POST(
        h.makePost("/api/v1/auth/signup", {
          fullName: "No Resend Fallback Check",
          email: "qa@invalid.example",
          password: "StrongPassword!2026",
          confirmPassword: "StrongPassword!2026",
        }),
      );
      assert.equal(signupRes.status, 503);
      assert.equal(h.counters.generateLinkCalls, 0);
      assert.equal(h.counters.serverSignUpCalls, 0);
      assert.equal(networkCalls.length, 0);
    });
  }
});

test("Phase 2Q.25 (Phase C): isSubscriptionBillingEnabled & isRazorpayPaymentsEnabled fail closed unless explicitly 'true' on server", async () => {
  await withEnvAndBlockedNetwork(STAGING_ENV_BASE, async () => {
    const serverEnv = loadTsModule("src/schemas/server-env.ts");

    for (const val of [undefined, "", "false", "FALSE", "0", "1", "yes", "on", "invalid", "enabled"]) {
      if (val === undefined) {
        delete process.env.SUBSCRIPTION_BILLING_ENABLED;
        delete process.env.RAZORPAY_PAYMENTS_ENABLED;
      } else {
        process.env.SUBSCRIPTION_BILLING_ENABLED = val;
        process.env.RAZORPAY_PAYMENTS_ENABLED = val;
      }
      assert.equal(serverEnv.isSubscriptionBillingEnabled(), false, `SUBSCRIPTION_BILLING_ENABLED=${val}`);
      assert.equal(serverEnv.isRazorpayPaymentsEnabled(), false, `RAZORPAY_PAYMENTS_ENABLED=${val}`);
    }

    for (const truthy of ["true", "TRUE", "  true  "]) {
      process.env.SUBSCRIPTION_BILLING_ENABLED = truthy;
      process.env.RAZORPAY_PAYMENTS_ENABLED = truthy;
      assert.equal(serverEnv.isSubscriptionBillingEnabled(), true);
      assert.equal(serverEnv.isRazorpayPaymentsEnabled(), true);
    }

    const prevWindow = globalThis.window;
    globalThis.window = {};
    try {
      assert.equal(serverEnv.isSubscriptionBillingEnabled(), false);
      assert.equal(serverEnv.isRazorpayPaymentsEnabled(), false);
    } finally {
      if (prevWindow === undefined) {
        delete globalThis.window;
      } else {
        globalThis.window = prevWindow;
      }
    }
  });
});

test("Phase 2Q.25 (Phase C): Subscription routes enforce Owner guards and expose billingEnabled=false with zero payment provider calls", async () => {
  for (const flagValue of ["false", undefined, "invalid"]) {
    await withEnvAndBlockedNetwork(
      { ...STAGING_ENV_BASE, SUBSCRIPTION_BILLING_ENABLED: flagValue },
      async (networkCalls) => {
        let actorRole = "owner";
        let actorId = OWNER_ID;
        let adminClientCalls = 0;
        let rpcCalls = [];
        let overviewLoaderCalls = 0;

        const mocks = {
          "next/server": { NextResponse: MockNextResponse, connection: async () => {} },
          "@/lib/supabase/admin": {
            createSupabaseAdminClient: () => {
              adminClientCalls += 1;
              return {
                rpc: async (name, args) => {
                  rpcCalls.push({ name, args });
                  if (name === "request_subscription_plan_change") {
                    return {
                      data: [
                        {
                          outcome: "pending_payment_verification",
                          status: "incomplete",
                          invoice_id: INVOICE_ID,
                          invoice_number: "SW-20261229-TEST01",
                          reused_invoice: false,
                        },
                      ],
                      error: null,
                    };
                  }
                  throw new Error(`Unexpected RPC ${name}`);
                },
              };
            },
          },
          "@/lib/auth/rate-limit": {
            resolveRequiredClientIp: () => ({ ip: "203.0.113.42", ipHash: "ip_hash_sub" }),
            enforceRateLimits: async () => ({ allowed: true, retryAfterSeconds: 0 }),
          },
          "@/lib/auth/guards": {
            requireApiBusinessAccess: async (_bizId, opts = {}) => {
              if (actorRole === "anon") {
                return {
                  user: null,
                  business: null,
                  membership: null,
                  errorResponse: MockNextResponse.json(
                    { error: { code: "UNAUTHORIZED", message: "Authentication required." } },
                    { status: 401, headers: { "Cache-Control": "private, no-store" } },
                  ),
                };
              }
              if (opts.requireOwner && actorRole !== "owner") {
                return {
                  user: { id: actorId },
                  business: null,
                  membership: null,
                  errorResponse: MockNextResponse.json(
                    { error: { code: "FORBIDDEN", message: "Owner role required." } },
                    { status: 403, headers: { "Cache-Control": "private, no-store" } },
                  ),
                };
              }
              return {
                user: { id: actorId },
                business: { id: BIZ_ID, owner_id: OWNER_ID, timezone: "Asia/Kolkata" },
                membership: { role: "owner", is_active: true },
                errorResponse: null,
              };
            },
          },
          "@/lib/subscriptions/entitlements": {
            isSubscriptionSchemaMissingError: () => false,
            mapPlanRow: (row) => row,
            loadBusinessSubscriptionOverview: async () => {
              overviewLoaderCalls += 1;
              const serverEnv = loadTsModule("src/schemas/server-env.ts");
              return {
                schemaReady: true,
                billingEnabled: serverEnv.isSubscriptionBillingEnabled(),
                subscription: null,
                plans: [],
                invoices: [],
              };
            },
          },
        };

        const cache = new Map();
        const subGet = loadTsModule("src/app/api/v1/businesses/[businessId]/subscription/route.ts", mocks, cache);
        const changePlan = loadTsModule(
          "src/app/api/v1/businesses/[businessId]/subscription/change-plan/route.ts",
          mocks,
          cache,
        );
        const trialRoute = loadTsModule(
          "src/app/api/v1/businesses/[businessId]/subscription/trial/route.ts",
          mocks,
          cache,
        );
        const cancelRoute = loadTsModule(
          "src/app/api/v1/businesses/[businessId]/subscription/cancel/route.ts",
          mocks,
          cache,
        );
        const reactivateRoute = loadTsModule(
          "src/app/api/v1/businesses/[businessId]/subscription/reactivate/route.ts",
          mocks,
          cache,
        );
        const invCancelRoute = loadTsModule(
          "src/app/api/v1/businesses/[businessId]/subscription/invoices/[invoiceId]/cancel/route.ts",
          mocks,
          cache,
        );

        const ctx = { params: Promise.resolve({ businessId: BIZ_ID, invoiceId: INVOICE_ID }) };

        // Unauthenticated and non-owner guards run before any DB access
        for (const [role, id, expectedStatus] of [
          ["anon", null, 401],
          ["staff", STAFF_ID, 403],
          ["customer", CUSTOMER_ID, 403],
        ]) {
          actorRole = role;
          actorId = id;
          const r1 = await subGet.GET(makeNextRequest(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}/subscription`), ctx);
          const r2 = await changePlan.POST(makeNextRequest(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}/subscription/change-plan`, { method: "POST", body: JSON.stringify({ planSlug: "professional", billingInterval: "monthly" }) }), ctx);
          const r3 = await trialRoute.POST(makeNextRequest(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}/subscription/trial`, { method: "POST" }), ctx);
          const r4 = await cancelRoute.POST(makeNextRequest(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}/subscription/cancel`, { method: "POST", body: "{}" }), ctx);
          const r5 = await reactivateRoute.POST(makeNextRequest(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}/subscription/reactivate`, { method: "POST" }), ctx);
          const r6 = await invCancelRoute.POST(makeNextRequest(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}/subscription/invoices/${INVOICE_ID}/cancel`, { method: "POST", body: "{}" }), ctx);

          for (const res of [r1, r2, r3, r4, r5, r6]) {
            assert.equal(res.status, expectedStatus);
            assert.equal(res.headers.get("cache-control"), "private, no-store");
          }
        }
        assert.equal(adminClientCalls, 0);
        assert.equal(overviewLoaderCalls, 0);

        // Authenticated Owner GET /subscription sees billingEnabled: false
        actorRole = "owner";
        actorId = OWNER_ID;
        const getRes = await subGet.GET(
          makeNextRequest(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}/subscription`),
          ctx,
        );
        assert.equal(getRes.status, 200);
        assert.equal(getRes.headers.get("cache-control"), "private, no-store");
        const getJson = await getRes.json();
        assert.equal(getJson.data.billingEnabled, false);

        // Authenticated Owner POST /change-plan forwards p_billing_enabled: false and initiates zero external payment calls
        const postRes = await changePlan.POST(
          makeNextRequest(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}/subscription/change-plan`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ planSlug: "professional", billingInterval: "monthly" }),
          }),
          ctx,
        );
        assert.equal(postRes.status, 200);
        const postJson = await postRes.json();
        assert.equal(postJson.data.billingEnabled, false);
        assert.equal(postJson.data.outcome, "pending_payment_verification");
        assert.notEqual(postJson.data.status, "active");
        assert.equal(rpcCalls.length, 1);
        assert.equal(rpcCalls[0].args.p_billing_enabled, false);
        assert.equal(networkCalls.length, 0);
      },
    );
  }
});

test("Phase 2Q.25 (Phase C): Razorpay endpoints fail closed (503 / 302 payments_disabled) before DB access for authenticated Owners too", async () => {
  for (const flagValue of ["false", undefined, "invalid"]) {
    await withEnvAndBlockedNetwork(
      { ...STAGING_ENV_BASE, RAZORPAY_PAYMENTS_ENABLED: flagValue },
      async (networkCalls) => {
        let adminClientCalls = 0;
        let authGuardCalls = 0;
        const mocks = {
          "next/server": { NextResponse: MockNextResponse, connection: async () => {} },
          "@/lib/supabase/admin": {
            createSupabaseAdminClient: () => {
              adminClientCalls += 1;
              throw new Error("Admin DB client must not be constructed when payments are disabled");
            },
          },
          "@/lib/auth/guards": {
            requireApiUser: async () => {
              authGuardCalls += 1;
              return { user: { id: OWNER_ID }, errorResponse: null };
            },
            requireApiBusinessAccess: async () => {
              authGuardCalls += 1;
              return { user: { id: OWNER_ID }, business: { id: BIZ_ID }, errorResponse: null };
            },
          },
        };

        const cache = new Map();
        const checkout = loadTsModule("src/app/api/v1/payments/checkout/route.ts", mocks, cache);
        const verify = loadTsModule("src/app/api/v1/payments/verify/route.ts", mocks, cache);
        const cancel = loadTsModule("src/app/api/v1/payments/cancel/route.ts", mocks, cache);
        const webhook = loadTsModule("src/app/api/v1/webhooks/razorpay/route.ts", mocks, cache);
        const oauthConnect = loadTsModule("src/app/api/v1/businesses/[businessId]/payments/oauth/connect/route.ts", mocks, cache);
        const oauthDisconnect = loadTsModule("src/app/api/v1/businesses/[businessId]/payments/oauth/disconnect/route.ts", mocks, cache);
        const refund = loadTsModule("src/app/api/v1/businesses/[businessId]/payments/[paymentOrderId]/refund/route.ts", mocks, cache);
        const oauthCallback = loadTsModule("src/app/api/v1/payments/oauth/callback/route.ts", mocks, cache);
        const storefrontConfig = loadTsModule("src/lib/payments/storefront-config.ts", mocks, cache);

        const ctx = { params: Promise.resolve({ businessId: BIZ_ID, paymentOrderId: ORDER_ID }) };

        for (const res of [
          await checkout.POST(makeNextRequest("https://slotwise-staging.vercel.app/api/v1/payments/checkout", { method: "POST", body: "{}" })),
          await verify.POST(makeNextRequest("https://slotwise-staging.vercel.app/api/v1/payments/verify", { method: "POST", body: "{}" })),
          await cancel.POST(makeNextRequest("https://slotwise-staging.vercel.app/api/v1/payments/cancel", { method: "POST", body: "{}" })),
          await webhook.POST(makeNextRequest("https://slotwise-staging.vercel.app/api/v1/webhooks/razorpay", { method: "POST", body: "{}" })),
          await oauthConnect.GET(makeNextRequest(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}/payments/oauth/connect`), ctx),
          await oauthDisconnect.POST(makeNextRequest(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}/payments/oauth/disconnect`, { method: "POST" }), ctx),
          await refund.POST(makeNextRequest(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}/payments/${ORDER_ID}/refund`, { method: "POST", body: "{}" }), ctx),
        ]) {
          assert.equal(res.status, 503);
        }

        const cbRes = await oauthCallback.GET(
          makeNextRequest("https://slotwise-staging.vercel.app/api/v1/payments/oauth/callback?code=fake&state=fake"),
        );
        assert.equal(cbRes.status, 302);
        assert.equal(
          cbRes.headers.get("location"),
          "https://slotwise-staging.vercel.app/dashboard?razorpay_error=payments_disabled",
        );

        const sf = await storefrontConfig.getStorefrontOnlinePaymentConfig(BIZ_ID);
        assert.deepEqual(sf, { enabled: false, supportedCurrencies: [] });

        assert.equal(adminClientCalls, 0);
        assert.equal(authGuardCalls, 0);
        assert.equal(networkCalls.length, 0);
      },
    );
  }
});
