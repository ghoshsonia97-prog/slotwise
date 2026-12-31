import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const ROOT = process.cwd();

const BIZ_ID = "d29a5794-0e48-4aec-b0df-f491155409f0";
const OTHER_BIZ_ID = "99999999-9999-4999-8999-999999999999";
const OWNER_ID = "a0d17000-0000-4000-8000-000000000001";
const STAFF_ID = "a0d17000-0000-4000-8000-000000000002";
const ADMIN_ID = "a0d17000-0000-4000-8000-000000000099";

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
    fileName: fullPath,
  }).outputText;

  const mod = { exports: {} };
  cache.set(fullPath, mod);

  const fn = new Function(
    "require",
    "module",
    "exports",
    "__filename",
    "__dirname",
    transpiled,
  );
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

  fn(customRequire, mod, mod.exports, fullPath, path.dirname(fullPath));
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
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    return new MockNextResponse(data, {
      status: init.status ?? 200,
      headers,
    });
  }
}

function makeNextRequest(url, options = {}) {
  return new Request(url, options);
}

async function withEnv(overrides, fn) {
  const previous = {};
  for (const [k, v] of Object.entries(overrides)) {
    previous[k] = Object.prototype.hasOwnProperty.call(process.env, k)
      ? process.env[k]
      : undefined;
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
  try {
    return await fn();
  } finally {
    for (const [k, prevVal] of Object.entries(previous)) {
      if (prevVal === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = prevVal;
      }
    }
  }
}

function createStatefulSubscriptionClient(initialState) {
  const state = {
    subscription_plans: structuredClone(initialState.subscription_plans ?? []),
    business_subscriptions: structuredClone(
      initialState.business_subscriptions ?? [],
    ),
    subscription_invoices: structuredClone(
      initialState.subscription_invoices ?? [],
    ),
    subscription_payment_attempts: structuredClone(
      initialState.subscription_payment_attempts ?? [],
    ),
    referral_conversions: structuredClone(
      initialState.referral_conversions ?? [],
    ),
    businesses: structuredClone(initialState.businesses ?? []),
    profiles: structuredClone(initialState.profiles ?? []),
    platform_billing_settings: structuredClone(
      initialState.platform_billing_settings ?? [
        {
          id: true,
          default_trial_days: 14,
          grace_period_days: 3,
          enforce_plan_limits: false,
        },
      ],
    ),
    owner_trial_history: structuredClone(initialState.owner_trial_history ?? []),
    appointments: structuredClone(initialState.appointments ?? []),
    business_members: structuredClone(initialState.business_members ?? []),
    audit_logs: [],
  };

  let seq = 1;
  const nextUuid = (prefix) =>
    `${prefix}-0000-4000-8000-${String(seq++).padStart(12, "0")}`;

  const client = {
    state,
    async rpc() {
      // Simulate pre-migration environment to exercise TS fallback path cleanly
      return {
        data: null,
        error: {
          code: "42883",
          message: "function request_subscription_plan_change does not exist",
        },
      };
    },
    from(table) {
      const filters = [];
      let pendingAction = "select";
      let pendingInsertRow = null;
      let pendingUpdatePatch = null;
      let orderSpec = null;
      let maxRows = null;

      const matches = (row) =>
        filters.every(([kind, col, val]) => {
          if (kind === "eq") return row[col] === val;
          if (kind === "neq") return row[col] !== val;
          if (kind === "gte") return String(row[col] ?? "") >= String(val);
          if (kind === "is") return row[col] === val;
          if (kind === "in") return Array.isArray(val) && val.includes(row[col]);
          return true;
        });

      const run = () => {
        const rows = state[table];
        if (!Array.isArray(rows)) {
          return { data: null, error: { message: `Unknown table ${table}` } };
        }

        if (pendingAction === "insert") {
          const inserted = {
            id: pendingInsertRow.id ?? nextUuid("2c270000"),
            issued_at: new Date().toISOString(),
            created_at: new Date().toISOString(),
            paid_at: null,
            provider_invoice_id: null,
            ...structuredClone(pendingInsertRow),
          };
          rows.push(inserted);
          return { data: [inserted], error: null };
        }

        const matched = rows.filter(matches);

        if (pendingAction === "update") {
          const updated = matched.map((row) => {
            Object.assign(row, structuredClone(pendingUpdatePatch));
            return structuredClone(row);
          });
          return { data: updated, error: null };
        }

        let result = matched.map((r) => structuredClone(r));
        if (orderSpec) {
          const { col, ascending } = orderSpec;
          result.sort((a, b) => {
            const av = a[col] ?? "";
            const bv = b[col] ?? "";
            if (av === bv) return 0;
            return ascending ? (av > bv ? 1 : -1) : av < bv ? 1 : -1;
          });
        }
        if (typeof maxRows === "number") {
          result = result.slice(0, maxRows);
        }
        return { data: result, count: result.length, error: null };
      };

      const query = {
        select() {
          return query;
        },
        insert(row) {
          pendingAction = "insert";
          pendingInsertRow = row;
          return query;
        },
        update(patch) {
          pendingAction = "update";
          pendingUpdatePatch = patch;
          return query;
        },
        eq(col, val) {
          filters.push(["eq", col, val]);
          return query;
        },
        neq(col, val) {
          filters.push(["neq", col, val]);
          return query;
        },
        gte(col, val) {
          filters.push(["gte", col, val]);
          return query;
        },
        is(col, val) {
          filters.push(["is", col, val]);
          return query;
        },
        in(col, vals) {
          filters.push(["in", col, vals]);
          return query;
        },
        order(col, opts = {}) {
          orderSpec = { col, ascending: opts.ascending !== false };
          return query;
        },
        limit(n) {
          maxRows = n;
          return query;
        },
        async maybeSingle() {
          const res = run();
          if (res.error) return res;
          return { data: res.data[0] ?? null, error: null };
        },
        async single() {
          const res = run();
          if (res.error) return res;
          if (!res.data[0]) {
            return { data: null, error: { message: "Row not found" } };
          }
          return { data: res.data[0], error: null };
        },
        then(onFulfilled, onRejected) {
          try {
            return Promise.resolve(run()).then(onFulfilled, onRejected);
          } catch (err) {
            return Promise.reject(err).then(onFulfilled, onRejected);
          }
        },
      };

      return query;
    },
  };

  return client;
}

const STARTER_PLAN = {
  id: "plan-starter",
  slug: "starter",
  name: "Starter",
  description: "Starter tier",
  monthly_price_subunits: 0,
  annual_price_subunits: 0,
  currency: "INR",
  is_public: true,
  is_custom_starting_at: false,
  entitlements: {
    max_monthly_appointments: 50,
    max_staff_members: 1,
    analytics_tier: "basic",
    custom_branding: false,
    automated_reminders: false,
    priority_support: false,
  },
  features: [],
  sort_order: 1,
  is_active: true,
};

const GROWTH_PLAN = {
  id: "plan-growth",
  slug: "growth",
  name: "Growth",
  description: "Growth tier",
  monthly_price_subunits: 79900,
  annual_price_subunits: 799900,
  currency: "INR",
  is_public: true,
  is_custom_starting_at: false,
  entitlements: {
    max_monthly_appointments: 500,
    max_staff_members: 5,
    analytics_tier: "standard",
    custom_branding: true,
    automated_reminders: true,
    priority_support: false,
  },
  features: [],
  sort_order: 2,
  is_active: true,
};

const PRO_PLAN = {
  id: "plan-pro",
  slug: "professional",
  name: "Professional",
  description: "Pro tier",
  monthly_price_subunits: 199900,
  annual_price_subunits: 1999900,
  currency: "INR",
  is_public: true,
  is_custom_starting_at: false,
  entitlements: {
    max_monthly_appointments: null,
    max_staff_members: null,
    analytics_tier: "advanced",
    custom_branding: true,
    automated_reminders: true,
    priority_support: true,
  },
  features: [],
  sort_order: 3,
  is_active: true,
};

test("Phase 2Q.27 Task 1: open invoices render 'Pending Activation' when billingEnabled=false and 'Pending Payment' when billingEnabled=true", () => {
  const uiHelpers = loadTsModule("src/lib/subscriptions/ui-helpers.ts");

  assert.equal(
    uiHelpers.getSubscriptionInvoiceStatusLabel("open", false),
    "Pending Activation",
  );
  assert.notEqual(
    uiHelpers.getSubscriptionInvoiceStatusLabel("open", false),
    "Pending Payment",
  );
  assert.equal(
    uiHelpers.getSubscriptionInvoiceStatusLabel("open", true),
    "Pending Payment",
  );
  assert.equal(uiHelpers.getSubscriptionInvoiceStatusLabel("draft", false), "Draft");
  assert.equal(uiHelpers.getSubscriptionInvoiceStatusLabel("paid", false), "Paid");
  assert.equal(uiHelpers.getSubscriptionInvoiceStatusLabel("void", false), "Cancelled");
  assert.equal(
    uiHelpers.getSubscriptionInvoiceStatusLabel("uncollectible", false),
    "Uncollectible",
  );

  const billingManagerSource = fs.readFileSync(
    path.join(ROOT, "src/components/dashboard/billing-manager.tsx"),
    "utf8",
  );
  assert.match(
    billingManagerSource,
    /getSubscriptionInvoiceStatusLabel\(\s*inv\.status,\s*overview\.billingEnabled,?\s*\)/,
  );
  assert.match(
    billingManagerSource,
    /overview\.billingEnabled\s*\?\s*"Pending Payment"\s*:\s*"Pending Activation \(Not Paid\)"/,
  );
  assert.match(billingManagerSource, /handleCancelPendingInvoice/);
  assert.match(billingManagerSource, /Cancel Request/);
  assert.match(billingManagerSource, /sub\.billing_interval/);
  assert.match(billingManagerSource, /pending manual activation/);
  assert.doesNotMatch(billingManagerSource, /pending activation\/payment/);
});

test("Phase 2Q.27 Task 2: Compare & Switch Plans clearly explains manual support request and zero payment collection when billing is disabled", () => {
  const uiHelpers = loadTsModule("src/lib/subscriptions/ui-helpers.ts");

  const disabledNotice = uiHelpers.getPlanComparisonNotice(false);
  assert.match(disabledNotice, /checkout is currently unavailable/i);
  assert.match(disabledNotice, /manual support request/i);
  assert.match(disabledNotice, /no payment is collected/i);

  const enabledNotice = uiHelpers.getPlanComparisonNotice(true);
  assert.match(enabledNotice, /verified payment or authorized activation/i);

  const billingManagerSource = fs.readFileSync(
    path.join(ROOT, "src/components/dashboard/billing-manager.tsx"),
    "utf8",
  );
  assert.match(
    billingManagerSource,
    /getPlanComparisonNotice\(overview\.billingEnabled\)/,
  );
  assert.match(
    billingManagerSource,
    /Logs a manual support request — no payment collected\./,
  );
  assert.match(
    billingManagerSource,
    /\/api\/v1\/businesses\/\$\{businessId\}\/subscription\/change-plan/,
  );
});

test("Phase 2Q.27 Task 3: pending annual request preserves active monthly billing_interval, cancels cleanly, grants zero upgrades before activation, and applies requested interval on admin activation", async () => {
  await withEnv(
    {
      NODE_ENV: "test",
      SUBSCRIPTION_BILLING_ENABLED: "false",
      RAZORPAY_PAYMENTS_ENABLED: "false",
    },
    async () => {
      const lifecycle = loadTsModule("src/lib/subscriptions/lifecycle.ts");
      const entitlements = loadTsModule("src/lib/subscriptions/entitlements.ts");

      const plansById = new Map(
        [STARTER_PLAN, GROWTH_PLAN, PRO_PLAN].map((p) => [
          p.id,
          entitlements.mapPlanRow(p),
        ]),
      );
      const starterPlan = entitlements.mapPlanRow(STARTER_PLAN);

      const db = createStatefulSubscriptionClient({
        subscription_plans: [STARTER_PLAN, GROWTH_PLAN, PRO_PLAN],
        business_subscriptions: [
          {
            id: "sub-1",
            business_id: BIZ_ID,
            owner_id: OWNER_ID,
            plan_id: GROWTH_PLAN.id,
            pending_plan_id: null,
            billing_interval: "monthly",
            status: "active",
            trial_starts_at: null,
            trial_ends_at: null,
            current_period_start: "2026-12-01T00:00:00.000Z",
            current_period_end: "2099-01-01T00:00:00.000Z",
            grace_ends_at: null,
            cancel_at_period_end: false,
            cancelled_at: null,
            expired_at: null,
            provider: "manual",
            provider_subscription_id: null,
            provider_customer_id: null,
            admin_notes: null,
            last_override_by: null,
            last_override_at: null,
          },
        ],
      });

      // 1) Active Growth/monthly owner requests Professional Annual upgrade
      const req1 = await lifecycle.changeBusinessSubscriptionPlan(db, {
        businessId: BIZ_ID,
        actorId: OWNER_ID,
        planSlug: "professional",
        billingInterval: "annual",
      });

      assert.equal(req1.outcome, "pending_payment_verification");
      assert.equal(req1.billingEnabled, false);
      assert.equal(req1.reusedInvoice, false);
      assert.ok(req1.invoiceId);

      // Active billing_interval remains "monthly", pending_plan_id tracks PRO_PLAN
      assert.equal(db.state.business_subscriptions[0].billing_interval, "monthly");
      assert.equal(db.state.business_subscriptions[0].plan_id, GROWTH_PLAN.id);
      assert.equal(db.state.business_subscriptions[0].pending_plan_id, PRO_PLAN.id);
      assert.equal(db.state.business_subscriptions[0].status, "active");

      // Invoice stores the requested "annual" interval
      assert.equal(db.state.subscription_invoices.length, 1);
      assert.equal(db.state.subscription_invoices[0].billing_interval, "annual");
      assert.equal(
        db.state.subscription_invoices[0].amount_subunits,
        PRO_PLAN.annual_price_subunits,
      );

      // Entitlements remain strictly Growth (no Professional privileges granted)
      const resolvedDuringPending = entitlements.resolveEffectivePlan({
        subscription: db.state.business_subscriptions[0],
        plansById,
        starterPlan,
      });
      assert.equal(resolvedDuringPending.effectivePlan.slug, "growth");
      assert.equal(
        resolvedDuringPending.effectivePlan.entitlements.max_staff_members,
        5,
      );
      assert.equal(
        resolvedDuringPending.effectivePlan.entitlements.priority_support,
        false,
      );

      // 2) Repeating the same annual request reuses open invoice and still preserves monthly
      const req2 = await lifecycle.changeBusinessSubscriptionPlan(db, {
        businessId: BIZ_ID,
        actorId: OWNER_ID,
        planSlug: "professional",
        billingInterval: "annual",
      });
      assert.equal(req2.reusedInvoice, true);
      assert.equal(req2.invoiceId, req1.invoiceId);
      assert.equal(db.state.business_subscriptions[0].billing_interval, "monthly");

      // 3) Cancelling pending invoice voids the invoice and preserves original active "monthly" interval
      const cancelled = await lifecycle.cancelPendingSubscriptionInvoice(db, {
        businessId: BIZ_ID,
        invoiceId: req1.invoiceId,
        actorId: OWNER_ID,
        reason: "Changed mind",
      });
      assert.equal(cancelled.status, "void");
      assert.equal(db.state.business_subscriptions[0].pending_plan_id, null);
      assert.equal(db.state.business_subscriptions[0].billing_interval, "monthly");
      assert.equal(db.state.business_subscriptions[0].plan_id, GROWTH_PLAN.id);

      // 4) Request again (annual), then authorized admin activation applies the requested interval
      const req3 = await lifecycle.changeBusinessSubscriptionPlan(db, {
        businessId: BIZ_ID,
        actorId: OWNER_ID,
        planSlug: "professional",
        billingInterval: "annual",
      });
      assert.equal(db.state.business_subscriptions[0].billing_interval, "monthly");
      assert.equal(db.state.subscription_invoices[1].billing_interval, "annual");
      assert.ok(req3.invoiceId);

      const activated = await lifecycle.adminOverrideBusinessSubscription(db, {
        businessId: BIZ_ID,
        adminUserId: ADMIN_ID,
        planSlug: "professional",
        billingInterval: "annual",
        status: "active",
        periodDays: 365,
        reason: "Offline annual bank transfer verified",
      });

      assert.equal(activated.status, "active");
      assert.equal(activated.planSlug, "professional");
      assert.equal(db.state.business_subscriptions[0].plan_id, PRO_PLAN.id);
      assert.equal(db.state.business_subscriptions[0].pending_plan_id, null);
      assert.equal(db.state.business_subscriptions[0].billing_interval, "annual");
      assert.equal(db.state.subscription_invoices[1].status, "void");

      const resolvedAfterAdmin = entitlements.resolveEffectivePlan({
        subscription: db.state.business_subscriptions[0],
        plansById,
        starterPlan,
      });
      assert.equal(resolvedAfterAdmin.effectivePlan.slug, "professional");
      assert.equal(
        resolvedAfterAdmin.effectivePlan.entitlements.max_staff_members,
        null,
      );
      assert.equal(
        resolvedAfterAdmin.effectivePlan.entitlements.priority_support,
        true,
      );
    },
  );
});

test("Phase 2Q.27 Task 3: incomplete Starter subscription requesting paid annual plan grants Starter-only capabilities before activation and resets to Starter monthly on cancel", async () => {
  await withEnv(
    {
      NODE_ENV: "test",
      SUBSCRIPTION_BILLING_ENABLED: "false",
      RAZORPAY_PAYMENTS_ENABLED: "false",
    },
    async () => {
      const lifecycle = loadTsModule("src/lib/subscriptions/lifecycle.ts");
      const entitlements = loadTsModule("src/lib/subscriptions/entitlements.ts");

      const plansById = new Map(
        [STARTER_PLAN, GROWTH_PLAN, PRO_PLAN].map((p) => [
          p.id,
          entitlements.mapPlanRow(p),
        ]),
      );
      const starterPlan = entitlements.mapPlanRow(STARTER_PLAN);

      const db = createStatefulSubscriptionClient({
        subscription_plans: [STARTER_PLAN, GROWTH_PLAN, PRO_PLAN],
        business_subscriptions: [
          {
            id: "sub-starter",
            business_id: BIZ_ID,
            owner_id: OWNER_ID,
            plan_id: STARTER_PLAN.id,
            pending_plan_id: null,
            billing_interval: "monthly",
            status: "expired",
            trial_starts_at: null,
            trial_ends_at: null,
            current_period_start: null,
            current_period_end: null,
            grace_ends_at: null,
            cancel_at_period_end: false,
            cancelled_at: null,
            expired_at: "2026-12-20T00:00:00.000Z",
            provider: "manual",
            provider_subscription_id: null,
            provider_customer_id: null,
          },
        ],
      });

      const pending = await lifecycle.changeBusinessSubscriptionPlan(db, {
        businessId: BIZ_ID,
        actorId: OWNER_ID,
        planSlug: "growth",
        billingInterval: "annual",
      });

      assert.equal(pending.status, "incomplete");
      assert.equal(db.state.business_subscriptions[0].billing_interval, "monthly");
      assert.equal(db.state.subscription_invoices[0].billing_interval, "annual");

      const resolved = entitlements.resolveEffectivePlan({
        subscription: db.state.business_subscriptions[0],
        plansById,
        starterPlan,
      });
      assert.equal(resolved.effectivePlan.slug, "starter");
      assert.equal(
        resolved.effectivePlan.entitlements.max_monthly_appointments,
        50,
      );
      assert.equal(resolved.effectivePlan.entitlements.max_staff_members, 1);

      await lifecycle.cancelPendingSubscriptionInvoice(db, {
        businessId: BIZ_ID,
        invoiceId: pending.invoiceId,
        actorId: OWNER_ID,
      });

      assert.equal(db.state.business_subscriptions[0].status, "active");
      assert.equal(db.state.business_subscriptions[0].pending_plan_id, null);
      assert.equal(db.state.business_subscriptions[0].billing_interval, "monthly");
    },
  );
});

test("Phase 2Q.27 Task 3: admin SaaS API enriches pending requested plan & billing interval from open invoices without changing active billing_interval", async () => {
  const db = createStatefulSubscriptionClient({
    subscription_plans: [STARTER_PLAN, GROWTH_PLAN, PRO_PLAN],
    business_subscriptions: [
      {
        id: "sub-admin-1",
        business_id: BIZ_ID,
        owner_id: OWNER_ID,
        plan_id: GROWTH_PLAN.id,
        pending_plan_id: PRO_PLAN.id,
        billing_interval: "monthly",
        status: "active",
        trial_ends_at: null,
        current_period_end: "2099-01-01T00:00:00.000Z",
        updated_at: "2026-12-29T10:00:00.000Z",
      },
    ],
    subscription_invoices: [
      {
        id: "inv-open-1",
        business_id: BIZ_ID,
        plan_id: PRO_PLAN.id,
        invoice_number: "SW-INV-20261229-0001",
        billing_interval: "annual",
        status: "open",
        created_at: "2026-12-29T10:00:00.000Z",
      },
    ],
    businesses: [
      {
        id: BIZ_ID,
        name: "Studio One",
        slug: "studio-one",
        status: "active",
        owner_id: OWNER_ID,
      },
    ],
    profiles: [
      {
        id: OWNER_ID,
        full_name: "Owner One",
        email: "owner@example.com",
      },
    ],
  });

  const mocks = {
    "@/lib/auth/guards": {
      requireApiPlatformAdmin: async () => ({
        user: { id: ADMIN_ID },
        errorResponse: null,
      }),
    },
    "@/lib/supabase/admin": {
      createSupabaseAdminClient: () => db,
    },
    "@/lib/subscriptions/analytics": {
      loadAdminSaasOverview: async () => ({
        schemaReady: true,
        billingEnabled: false,
        metrics: {},
        settings: {},
      }),
    },
    "@/lib/api-response": {
      apiPrivateSuccess: (data) => MockNextResponse.json({ data }),
      apiPrivateError: (code, message, status = 400) =>
        MockNextResponse.json({ error: { code, message } }, { status }),
    },
  };

  const adminSaasRoute = loadTsModule("src/app/api/v1/admin/saas/route.ts", mocks);
  const res = await adminSaasRoute.GET();
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.data.subscriptions.length, 1);

  const item = json.data.subscriptions[0];
  assert.equal(item.planSlug, "growth");
  assert.equal(item.billing_interval, "monthly");
  assert.equal(item.pendingPlanSlug, "professional");
  assert.equal(item.pendingPlanName, "Professional");
  assert.equal(item.pendingBillingInterval, "annual");
  assert.equal(item.pendingInvoiceNumber, "SW-INV-20261229-0001");
});

test("Phase 2Q.27 Task 3: forward-only SQL migration preserves signature, service_role ACL, and active business_subscriptions.billing_interval", () => {
  const migrationPath = path.join(
    ROOT,
    "supabase/migrations/20261231093117_harden_pending_billing_interval.sql",
  );
  assert.equal(fs.existsSync(migrationPath), true);
  const sql = fs.readFileSync(migrationPath, "utf8");

  assert.match(sql, /create or replace function public\.request_subscription_plan_change\(/);
  assert.match(sql, /security invoker/);
  assert.match(sql, /set search_path = ''/);
  assert.match(sql, /revoke all on function public\.request_subscription_plan_change[\s\S]*from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.request_subscription_plan_change[\s\S]*to service_role/);

  // Pending-upgrade updates to business_subscriptions must only touch pending_plan_id and status (not billing_interval)
  const pendingUpdates = [...sql.matchAll(/update public\.business_subscriptions bs\s+set([\s\S]*?)where bs\.id = v_sub\.id;/g)];
  // 1st update = scheduled free downgrade (doesn't touch billing_interval)
  // 2nd update = immediate free activation (sets billing_interval = p_billing_interval)
  // 3rd & 4th updates = pending paid plan change (existing invoice & new invoice) -> must NOT set billing_interval
  assert.equal(pendingUpdates.length, 4);
  assert.doesNotMatch(pendingUpdates[0][1], /billing_interval/);
  assert.match(pendingUpdates[1][1], /billing_interval\s*=\s*p_billing_interval/);
  assert.doesNotMatch(pendingUpdates[2][1], /billing_interval/);
  assert.doesNotMatch(pendingUpdates[3][1], /billing_interval/);

  // Paid open invoice insert still captures requested p_billing_interval
  assert.match(
    sql,
    /insert into public\.subscription_invoices[\s\S]*billing_interval[\s\S]*p_billing_interval/,
  );

  // Earlier applied security migration was not modified
  const priorMigrationPath = path.join(
    ROOT,
    "supabase/migrations/20261224190752_saas_security_and_lifecycle_hardening.sql",
  );
  assert.equal(fs.existsSync(priorMigrationPath), true);
});

test("Phase 2Q.27 Security Boundaries: change-plan enforces owner-only tenant isolation and payment checkout fails closed when disabled", async () => {
  await withEnv(
    {
      NODE_ENV: "test",
      SUBSCRIPTION_BILLING_ENABLED: "false",
      RAZORPAY_PAYMENTS_ENABLED: "false",
    },
    async () => {
      let capturedRequireOwner = null;
      let lifecycleCalled = 0;

      const changePlanRoute = loadTsModule(
        "src/app/api/v1/businesses/[businessId]/subscription/change-plan/route.ts",
        {
          "next/server": { NextResponse: MockNextResponse, connection: async () => {} },
          "@/lib/supabase/admin": {
            createSupabaseAdminClient: () => ({}),
          },
          "@/lib/auth/guards": {
            requireApiBusinessAccess: async (businessId, opts = {}) => {
              capturedRequireOwner = opts.requireOwner ?? false;
              if (businessId === OTHER_BIZ_ID) {
                return {
                  user: { id: STAFF_ID },
                  business: null,
                  membership: null,
                  errorResponse: MockNextResponse.json(
                    { error: { code: "FORBIDDEN", message: "Owner role required." } },
                    { status: 403, headers: { "Cache-Control": "private, no-store" } },
                  ),
                };
              }
              return {
                user: { id: OWNER_ID },
                business: { id: BIZ_ID },
                membership: { role: "owner", is_active: true },
                errorResponse: null,
              };
            },
          },
          "@/lib/subscriptions/lifecycle": {
            changeBusinessSubscriptionPlan: async () => {
              lifecycleCalled += 1;
              return {
                outcome: "pending_payment_verification",
                status: "active",
                invoiceId: "inv-1",
                invoiceNumber: "SW-INV-1",
                reusedInvoice: false,
                billingEnabled: false,
              };
            },
          },
        },
      );

      const denied = await changePlanRoute.POST(
        makeNextRequest(
          `https://slotwise-staging.vercel.app/api/v1/businesses/${OTHER_BIZ_ID}/subscription/change-plan`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ planSlug: "professional", billingInterval: "annual" }),
          },
        ),
        { params: Promise.resolve({ businessId: OTHER_BIZ_ID }) },
      );

      assert.equal(capturedRequireOwner, true);
      assert.equal(denied.status, 403);
      assert.equal(lifecycleCalled, 0);

      const checkoutRoute = loadTsModule("src/app/api/v1/payments/checkout/route.ts", {
        "next/server": { NextResponse: MockNextResponse, connection: async () => {} },
      });
      const checkoutRes = await checkoutRoute.POST(
        makeNextRequest("https://slotwise-staging.vercel.app/api/v1/payments/checkout", {
          method: "POST",
          body: "{}",
        }),
      );
      assert.equal(checkoutRes.status, 503);
    },
  );
});

test("Phase 2Q.27 Task 4B & 4C: repeated cancelBusinessSubscription is idempotent and admin override rejects non-admins with private no-store headers", async () => {
  const lifecycle = loadTsModule("src/lib/subscriptions/lifecycle.ts");
  const db = createStatefulSubscriptionClient({
    subscription_plans: [STARTER_PLAN, GROWTH_PLAN, PRO_PLAN],
    business_subscriptions: [
      {
        id: "sub-cancel-1",
        business_id: BIZ_ID,
        owner_id: OWNER_ID,
        plan_id: GROWTH_PLAN.id,
        pending_plan_id: PRO_PLAN.id,
        billing_interval: "monthly",
        status: "active",
        trial_starts_at: null,
        trial_ends_at: null,
        current_period_start: "2026-12-01T00:00:00.000Z",
        current_period_end: "2099-01-01T00:00:00.000Z",
        cancel_at_period_end: false,
        cancelled_at: null,
      },
    ],
    subscription_invoices: [
      {
        id: "inv-cancel-open",
        business_id: BIZ_ID,
        subscription_id: "sub-cancel-1",
        plan_id: PRO_PLAN.id,
        invoice_number: "SW-INV-CANCEL-1",
        billing_interval: "annual",
        status: "open",
        paid_at: null,
        provider_invoice_id: null,
        metadata: {},
      },
    ],
  });

  const c1 = await lifecycle.cancelBusinessSubscription(db, {
    businessId: BIZ_ID,
    actorId: OWNER_ID,
    reason: "Stopping renewal",
  });
  assert.equal(c1.status, "cancelled");
  assert.equal(c1.cancelAtPeriodEnd, true);
  assert.equal(db.state.business_subscriptions[0].plan_id, GROWTH_PLAN.id);
  assert.equal(db.state.business_subscriptions[0].pending_plan_id, null);
  assert.equal(db.state.business_subscriptions[0].billing_interval, "monthly");
  assert.equal(db.state.subscription_invoices[0].status, "void");

  // Second cancel call remains idempotent and preserves remaining active paid period & plan_id
  const c2 = await lifecycle.cancelBusinessSubscription(db, {
    businessId: BIZ_ID,
    actorId: OWNER_ID,
    reason: "Duplicate click",
  });
  assert.equal(c2.status, "cancelled");
  assert.equal(c2.cancelAtPeriodEnd, true);
  assert.equal(db.state.business_subscriptions[0].plan_id, GROWTH_PLAN.id);
  assert.equal(db.state.business_subscriptions[0].billing_interval, "monthly");

  // Admin override route enforces requireApiPlatformAdmin() and sets private, no-store
  let role = "owner";
  let dbCreated = 0;
  const overrideRoute = loadTsModule(
    "src/app/api/v1/admin/saas/subscriptions/[businessId]/override/route.ts",
    {
      "next/server": { NextResponse: MockNextResponse, connection: async () => {} },
      "@/lib/auth/guards": {
        requireApiPlatformAdmin: async () => {
          if (role !== "admin") {
            return {
              user: { id: OWNER_ID },
              errorResponse: MockNextResponse.json(
                { error: { code: "FORBIDDEN", message: "Platform admin access required." } },
                { status: 403, headers: { "Cache-Control": "private, no-store" } },
              ),
            };
          }
          return { user: { id: ADMIN_ID }, errorResponse: null };
        },
      },
      "@/lib/supabase/admin": {
        createSupabaseAdminClient: () => {
          dbCreated += 1;
          return db;
        },
      },
      "@/lib/subscriptions/lifecycle": {
        adminOverrideBusinessSubscription: async () => ({
          subscriptionId: "sub-cancel-1",
          status: "active",
          planSlug: "professional",
        }),
      },
    },
  );

  const nonAdminRes = await overrideRoute.POST(
    makeNextRequest(
      `https://slotwise-staging.vercel.app/api/v1/admin/saas/subscriptions/${BIZ_ID}/override`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          planSlug: "professional",
          billingInterval: "annual",
          status: "active",
          periodDays: 365,
          reason: "Unauthorized attempt",
        }),
      },
    ),
    { params: Promise.resolve({ businessId: BIZ_ID }) },
  );
  assert.equal(nonAdminRes.status, 403);
  assert.equal(dbCreated, 0);
  assert.equal(nonAdminRes.headers.get("cache-control"), "private, no-store");

  role = "admin";
  const adminRes = await overrideRoute.POST(
    makeNextRequest(
      `https://slotwise-staging.vercel.app/api/v1/admin/saas/subscriptions/${BIZ_ID}/override`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          planSlug: "professional",
          billingInterval: "annual",
          status: "active",
          periodDays: 365,
          reason: "Authorized activation",
        }),
      },
    ),
    { params: Promise.resolve({ businessId: BIZ_ID }) },
  );
  assert.equal(adminRes.status, 200);
  assert.equal(adminRes.headers.get("cache-control"), "private, no-store");
  assert.equal(dbCreated, 1);
});

test("Hidden & inactive subscription plans are excluded from Owner catalog, Owner APIs, and public /api/v1/plans while remaining inspectable by Platform Admin", async () => {
  await withEnv(
    {
      NODE_ENV: "test",
      SUBSCRIPTION_BILLING_ENABLED: "false",
      RAZORPAY_PAYMENTS_ENABLED: "false",
    },
    async () => {
      const HIDDEN_PLAN = {
        ...GROWTH_PLAN,
        id: "plan-hidden-qa",
        slug: "qa_disposable_plan",
        name: "QA Disposable Plan",
        is_public: false,
        is_active: true,
        sort_order: 99,
      };
      const INACTIVE_PLAN = {
        ...GROWTH_PLAN,
        id: "plan-inactive",
        slug: "legacy_retired",
        name: "Legacy Retired Plan",
        is_public: true,
        is_active: false,
        sort_order: 98,
      };

      const db = createStatefulSubscriptionClient({
        subscription_plans: [
          STARTER_PLAN,
          PRO_PLAN,
          HIDDEN_PLAN,
          INACTIVE_PLAN,
        ],
        business_subscriptions: [
          {
            id: "sub-vis-1",
            business_id: BIZ_ID,
            owner_id: OWNER_ID,
            plan_id: PRO_PLAN.id,
            pending_plan_id: null,
            billing_interval: "monthly",
            status: "trialing",
            trial_starts_at: "2026-12-26T00:00:00.000Z",
            trial_ends_at: "2027-01-08T00:00:00.000Z",
            current_period_start: null,
            current_period_end: "2027-01-08T00:00:00.000Z",
            grace_ends_at: null,
            cancel_at_period_end: false,
            cancelled_at: null,
            expired_at: null,
            provider: "manual",
          },
        ],
        businesses: [
          {
            id: BIZ_ID,
            name: "Audit Clinic",
            slug: "audit-clinic",
            status: "active",
            owner_id: OWNER_ID,
          },
        ],
        profiles: [
          { id: OWNER_ID, full_name: "Audit Owner", email: "owner@example.com" },
        ],
      });

      const entitlements = loadTsModule("src/lib/subscriptions/entitlements.ts");
      const lifecycle = loadTsModule("src/lib/subscriptions/lifecycle.ts");

      // 1-3) Owner overview exposes ONLY active + public plans, omitting hidden and inactive plans
      const overview = await entitlements.loadBusinessSubscriptionOverview(
        db,
        BIZ_ID,
        OWNER_ID,
        "Asia/Kolkata",
      );
      assert.deepEqual(
        overview.allPlans.map((p) => p.slug),
        ["starter", "professional"],
      );
      assert.equal(overview.effectivePlan.slug, "professional");

      // Owner GET /api/v1/businesses/[businessId]/subscription response excludes hidden/inactive plans
      const ownerSubRoute = loadTsModule(
        "src/app/api/v1/businesses/[businessId]/subscription/route.ts",
        {
          "@/lib/supabase/admin": { createSupabaseAdminClient: () => db },
          "@/lib/auth/guards": {
            requireApiBusinessAccess: async () => ({
              user: { id: OWNER_ID },
              business: { id: BIZ_ID, owner_id: OWNER_ID, timezone: "Asia/Kolkata" },
              membership: { role: "owner", is_active: true },
              errorResponse: null,
            }),
          },
          "@/lib/api-response": {
            apiPrivateSuccess: (d) =>
              MockNextResponse.json({ data: d }, { headers: { "Cache-Control": "private, no-store" } }),
            apiPrivateError: (c, m, s) =>
              MockNextResponse.json({ error: { code: c, message: m } }, { status: s }),
          },
        },
      );
      const ownerRes = await ownerSubRoute.GET(
        makeNextRequest(`https://slotwise-staging.vercel.app/api/v1/businesses/${BIZ_ID}/subscription`),
        { params: Promise.resolve({ businessId: BIZ_ID }) },
      );
      assert.equal(ownerRes.status, 200);
      const ownerJson = await ownerRes.json();
      assert.deepEqual(
        ownerJson.data.allPlans.map((p) => p.slug),
        ["starter", "professional"],
      );

      // Owner cannot directly request hidden or inactive plans even via API payload
      await assert.rejects(
        () =>
          lifecycle.changeBusinessSubscriptionPlan(db, {
            businessId: BIZ_ID,
            ownerId: OWNER_ID,
            actorId: OWNER_ID,
            planSlug: "qa_disposable_plan",
            billingInterval: "monthly",
          }),
        /PLAN_NOT_FOUND/,
      );
      await assert.rejects(
        () =>
          lifecycle.changeBusinessSubscriptionPlan(db, {
            businessId: BIZ_ID,
            ownerId: OWNER_ID,
            actorId: OWNER_ID,
            planSlug: "legacy_retired",
            billingInterval: "monthly",
          }),
        /PLAN_NOT_FOUND/,
      );

      // 4) Platform Admin SaaS API still sees hidden plans for admin inspection
      const adminSaasRoute = loadTsModule("src/app/api/v1/admin/saas/route.ts", {
        "@/lib/auth/guards": {
          requireApiPlatformAdmin: async () => ({
            user: { id: ADMIN_ID },
            errorResponse: null,
          }),
        },
        "@/lib/supabase/admin": { createSupabaseAdminClient: () => db },
        "@/lib/subscriptions/analytics": {
          loadAdminSaasOverview: async () => ({
            schemaReady: true,
            billingEnabled: false,
            metrics: {},
            settings: {},
          }),
        },
        "@/lib/api-response": {
          apiPrivateSuccess: (d) => MockNextResponse.json({ data: d }),
          apiPrivateError: (c, m, s = 400) =>
            MockNextResponse.json({ error: { code: c, message: m } }, { status: s }),
        },
      });
      const adminRes = await adminSaasRoute.GET();
      assert.equal(adminRes.status, 200);
      const adminJson = await adminRes.json();
      assert.equal(
        adminJson.data.plans.some((p) => p.slug === "qa_disposable_plan" && p.is_public === false),
        true,
      );

      // 5) Public /api/v1/plans returns strictly public + active plans
      const publicPlansRoute = loadTsModule("src/app/api/v1/plans/route.ts", {
        "next/server": { NextResponse: MockNextResponse },
        "@/lib/supabase/server": { createSupabaseServerClient: async () => db },
        "@/lib/api-response": {
          apiSuccess: (d) => MockNextResponse.json({ data: d }),
          apiError: (c, m, s) =>
            MockNextResponse.json({ error: { code: c, message: m } }, { status: s }),
        },
      });
      const pubRes = await publicPlansRoute.GET();
      assert.equal(pubRes.status, 200);
      const pubJson = await pubRes.json();
      assert.deepEqual(
        pubJson.data.plans.map((p) => p.slug),
        ["starter", "professional"],
      );

      // 6) BillingManager component also filters comparablePlans defensively
      const billingSrc = fs.readFileSync(
        path.join(ROOT, "src/components/dashboard/billing-manager.tsx"),
        "utf8",
      );
      assert.match(billingSrc, /comparablePlans\s*=\s*overview\.allPlans\.filter/);
    },
  );
});
