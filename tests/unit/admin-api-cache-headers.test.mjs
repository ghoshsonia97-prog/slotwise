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
}

const nextServerMock = { NextResponse: MockNextResponse };
const apiResponse = loadTsModule("src/lib/api-response.ts", {
  "next/server": nextServerMock,
});
const securityHeaders = loadTsModule("src/lib/security/headers.ts");

function applyProxyCacheSimulation(res, pathname) {
  return securityHeaders.applySecurityHeaders(
    res,
    {
      nextUrl: new URL(`https://slotwise-staging.vercel.app${pathname}`),
      headers: new Headers({ "x-forwarded-proto": "https" }),
    },
    {
      NODE_ENV: "production",
      NEXT_PUBLIC_SUPABASE_URL: "https://osnbqmlbvivqtsnwtlla.supabase.co",
    },
  );
}

function makeAdminDbMock(options = {}) {
  return {
    from() {
      const chain = {
        select() {
          return chain;
        },
        eq() {
          return chain;
        },
        or() {
          return chain;
        },
        in() {
          return chain;
        },
        order() {
          return chain;
        },
        range() {
          return Promise.resolve(
            options.failAll
              ? { data: null, count: 0, error: { message: "DB error" } }
              : { data: [], count: 0, error: null },
          );
        },
        limit() {
          return Promise.resolve(
            options.failAll
              ? { data: null, error: { message: "DB error" } }
              : { data: [], error: null },
          );
        },
        maybeSingle() {
          return Promise.resolve(
            options.failAll
              ? { data: null, error: { message: "DB error" } }
              : { data: null, error: null },
          );
        },
        then(resolve) {
          return Promise.resolve(
            options.failAll
              ? { data: null, count: 0, error: { message: "DB error" } }
              : { data: [], count: 0, error: null },
          ).then(resolve);
        },
      };
      return chain;
    },
  };
}

function makeAdminGuardMock({ allowed = true, status = 403, supabaseDb }) {
  return {
    requireApiPlatformAdmin: async () => {
      if (!allowed) {
        return {
          user: null,
          supabase: supabaseDb ?? makeAdminDbMock(),
          errorResponse: apiResponse.apiPrivateError(
            status === 401 ? "UNAUTHORIZED" : "FORBIDDEN",
            status === 401 ? "Authentication required." : "Platform administrator privileges required.",
            status,
          ),
        };
      }
      return {
        user: { id: "admin-1", app_metadata: { platform_role: "admin" } },
        supabase: supabaseDb ?? makeAdminDbMock(),
        errorResponse: null,
      };
    },
  };
}

test("Admin SaaS route emits Cache-Control: private, no-store directly on GET/PATCH success and error responses", async () => {
  function loadSaas({ guardOpts, overviewResult, throwOverview = false, failDb = false }) {
    return loadTsModule("src/app/api/v1/admin/saas/route.ts", {
      "next/server": nextServerMock,
      "@/lib/api-response": apiResponse,
      "@/lib/auth/guards": makeAdminGuardMock(guardOpts),
      "@/lib/supabase/admin": {
        createSupabaseAdminClient: () => makeAdminDbMock({ failAll: failDb }),
      },
      "@/lib/subscriptions/analytics": {
        loadAdminSaasOverview: async () => {
          if (throwOverview) {
            throw new Error("SaaS overview failure");
          }
          return overviewResult;
        },
      },
      "@/lib/subscriptions/entitlements": {
        isSubscriptionSchemaMissingError: () => false,
        mapPlanRow: (row) => row,
      },
    });
  }

  // 1. Direct GET success (schemaReady: true) -> private, no-store WITHOUT needing proxy
  const okRoute = loadSaas({
    guardOpts: { allowed: true },
    overviewResult: {
      schemaReady: true,
      billingEnabled: false,
      settings: { default_trial_days: 14, grace_period_days: 3, enforce_plan_limits: false },
      summary: {},
      planDistribution: [],
      registrationTrends: [],
      referralSummary: {},
    },
  });
  const okRes = await okRoute.GET();
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("cache-control"), "private, no-store");
  assert.equal(applyProxyCacheSimulation(okRes, "/api/v1/admin/saas").headers.get("cache-control"), "private, no-store");

  // 2. Direct GET success (schemaReady: false) -> private, no-store
  const unreadyRoute = loadSaas({
    guardOpts: { allowed: true },
    overviewResult: { schemaReady: false, billingEnabled: false },
  });
  const unreadyRes = await unreadyRoute.GET();
  assert.equal(unreadyRes.status, 200);
  assert.equal(unreadyRes.headers.get("cache-control"), "private, no-store");

  // 3. Direct GET 500 error -> private, no-store
  const errRoute = loadSaas({
    guardOpts: { allowed: true },
    throwOverview: true,
  });
  const errRes = await errRoute.GET();
  assert.equal(errRes.status, 500);
  assert.equal(errRes.headers.get("cache-control"), "private, no-store");

  // 4. Direct GET 401/403 denial -> private, no-store
  for (const denyStatus of [401, 403]) {
    const denyRoute = loadSaas({ guardOpts: { allowed: false, status: denyStatus } });
    const denyRes = await denyRoute.GET();
    assert.equal(denyRes.status, denyStatus);
    assert.equal(denyRes.headers.get("cache-control"), "private, no-store");
  }

  // 5. Direct PATCH bad JSON / validation errors -> private, no-store
  const badPatchRes = await okRoute.PATCH({
    json: async () => {
      throw new Error("bad json");
    },
  });
  assert.equal(badPatchRes.status, 400);
  assert.equal(badPatchRes.headers.get("cache-control"), "private, no-store");

  const unsupportedPatchRes = await okRoute.PATCH({
    json: async () => ({ kind: "unknown" }),
  });
  assert.equal(unsupportedPatchRes.status, 400);
  assert.equal(unsupportedPatchRes.headers.get("cache-control"), "private, no-store");
});

test("All Admin GET endpoints consistently serve Cache-Control: private, no-store across success and error paths", async () => {
  const prevPaymentsFlag = process.env.RAZORPAY_PAYMENTS_ENABLED;
  process.env.RAZORPAY_PAYMENTS_ENABLED = "false";

  try {
    const adminSpecs = [
      {
        path: "/api/v1/admin/overview",
        file: "src/app/api/v1/admin/overview/route.ts",
        makeReq: () => undefined,
      },
      {
        path: "/api/v1/admin/businesses",
        file: "src/app/api/v1/admin/businesses/route.ts",
        makeReq: () => ({ nextUrl: new URL("https://slotwise-staging.vercel.app/api/v1/admin/businesses") }),
        makeBadReq: () => ({ nextUrl: new URL("https://slotwise-staging.vercel.app/api/v1/admin/businesses?limit=9999") }),
      },
      {
        path: "/api/v1/admin/categories",
        file: "src/app/api/v1/admin/categories/route.ts",
        makeReq: () => undefined,
      },
      {
        path: "/api/v1/admin/audit-logs",
        file: "src/app/api/v1/admin/audit-logs/route.ts",
        makeReq: () => ({ nextUrl: new URL("https://slotwise-staging.vercel.app/api/v1/admin/audit-logs") }),
        makeBadReq: () => ({ nextUrl: new URL("https://slotwise-staging.vercel.app/api/v1/admin/audit-logs?page=0") }),
      },
      {
        path: "/api/v1/admin/payments",
        file: "src/app/api/v1/admin/payments/route.ts",
        makeReq: () => undefined,
      },
      {
        path: "/api/v1/admin/saas",
        file: "src/app/api/v1/admin/saas/route.ts",
        makeReq: () => undefined,
      },
    ];

    for (const spec of adminSpecs) {
      const okDb = makeAdminDbMock();
      const okMod = loadTsModule(spec.file, {
        "next/server": nextServerMock,
        "@/lib/api-response": apiResponse,
        "@/lib/auth/guards": makeAdminGuardMock({ allowed: true, supabaseDb: okDb }),
        "@/lib/supabase/admin": { createSupabaseAdminClient: () => okDb },
        "@/lib/subscriptions/analytics": {
          loadAdminSaasOverview: async () => ({
            schemaReady: true,
            billingEnabled: false,
            settings: { default_trial_days: 14, grace_period_days: 3, enforce_plan_limits: false },
          }),
        },
        "@/lib/subscriptions/entitlements": {
          isSubscriptionSchemaMissingError: () => false,
          mapPlanRow: (r) => r,
        },
      });

      const okRes = applyProxyCacheSimulation(await okMod.GET(spec.makeReq()), spec.path);
      assert.equal(okRes.status, 200, `${spec.path} expected 200`);
      assert.equal(
        okRes.headers.get("cache-control"),
        "private, no-store",
        `${spec.path} success must have Cache-Control: private, no-store`,
      );

      // DB error / bad query path -> private, no-store
      const errDb = makeAdminDbMock({ failAll: true });
      const errMod = loadTsModule(spec.file, {
        "next/server": nextServerMock,
        "@/lib/api-response": apiResponse,
        "@/lib/auth/guards": makeAdminGuardMock({ allowed: true, supabaseDb: errDb }),
        "@/lib/supabase/admin": { createSupabaseAdminClient: () => errDb },
        "@/lib/subscriptions/analytics": {
          loadAdminSaasOverview: async () => {
            throw new Error("DB fail");
          },
        },
        "@/lib/subscriptions/entitlements": {
          isSubscriptionSchemaMissingError: () => false,
          mapPlanRow: (r) => r,
        },
      });
      const errRes = applyProxyCacheSimulation(
        await errMod.GET(spec.makeBadReq ? spec.makeBadReq() : spec.makeReq()),
        spec.path,
      );
      assert.ok(errRes.status >= 400, `${spec.path} error path must return 4xx/5xx`);
      assert.equal(
        errRes.headers.get("cache-control"),
        "private, no-store",
        `${spec.path} error path must have Cache-Control: private, no-store`,
      );
    }
  } finally {
    if (prevPaymentsFlag === undefined) {
      delete process.env.RAZORPAY_PAYMENTS_ENABLED;
    } else {
      process.env.RAZORPAY_PAYMENTS_ENABLED = prevPaymentsFlag;
    }
  }
});
