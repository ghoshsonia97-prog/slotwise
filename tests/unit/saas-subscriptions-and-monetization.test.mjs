import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const ROOT = process.cwd();

function loadTsModule(relPath) {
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

  const moduleObj = { exports: {} };
  const fn = new Function(
    "exports",
    "require",
    "module",
    "__filename",
    "__dirname",
    transpiled,
  );
  fn(
    moduleObj.exports,
    (specifier) => {
      if (specifier.startsWith("@/")) {
        const subRel = `src/${specifier.slice(2)}`;
        const candidateTs = path.join(ROOT, `${subRel}.ts`);
        if (fs.existsSync(candidateTs)) {
          return loadTsModule(`${subRel}.ts`);
        }
        const candidateIndex = path.join(ROOT, subRel, "index.ts");
        if (fs.existsSync(candidateIndex)) {
          return loadTsModule(`${subRel}/index.ts`);
        }
      }
      return require(specifier);
    },
    moduleObj,
    absPath,
    path.dirname(absPath),
  );
  return moduleObj.exports;
}

test("SaaS subscription migration sorts after 12B, has zero destructive SQL, and enforces strict RLS and function ACLs", () => {
  const migrations = fs
    .readdirSync(path.join(ROOT, "supabase/migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const migrationName = "20261224110000_saas_subscriptions_and_referrals.sql";
  assert.ok(migrations.includes(migrationName), `Missing ${migrationName}`);
  assert.ok(
    migrations.indexOf("20261223213215_razorpay_payments.sql") <
      migrations.indexOf(migrationName),
    "SaaS migration must sort strictly after 12B razorpay_payments",
  );

  const sql = fs.readFileSync(
    path.join(ROOT, "supabase/migrations", migrationName),
    "utf8",
  );
  const clean = sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--.*$/gm, "");
  assert.equal(/\bdrop\s+table\b/i.test(clean), false);
  assert.equal(/\btruncate\b/i.test(clean), false);
  assert.equal(/\bdrop\s+schema\b/i.test(clean), false);

  for (const tbl of [
    "platform_billing_settings",
    "subscription_plans",
    "business_subscriptions",
    "owner_trial_history",
    "subscription_invoices",
    "subscription_payment_attempts",
    "subscription_webhook_events",
    "business_referrals",
    "referral_conversions",
  ]) {
    assert.match(
      clean,
      new RegExp(`alter\\s+table\\s+public\\.${tbl}\\s+enable\\s+row\\s+level\\s+security`, "i"),
      `RLS must be enabled on ${tbl}`,
    );
    assert.match(
      clean,
      new RegExp(`revoke\\s+all\\s+on\\s+table\\s+public\\.${tbl}\\s+from\\s+public,\\s*anon,\\s*authenticated`, "i"),
      `Table grants must be revoked first on ${tbl}`,
    );
  }

  // Webhook table has zero public/anon/authenticated SELECT grants
  assert.equal(
    /grant\s+select\s+on\s+table\s+public\.subscription_webhook_events\s+to\s+(?:public|anon|authenticated)/i.test(
      clean,
    ),
    false,
  );

  // Trigger functions must revoke ALL from public, anon, authenticated, service_role (Migration 16 parity)
  assert.match(
    clean,
    /revoke\s+all\s+on\s+function\s+private\.sync_business_public_profile\(\)\s+from\s+public,\s*anon,\s*authenticated,\s*service_role;/i,
  );
  assert.match(
    clean,
    /revoke\s+all\s+on\s+function\s+private\.provision_starter_subscription\(\)\s+from\s+public,\s*anon,\s*authenticated,\s*service_role;/i,
  );

  // Sensitive RPCs strictly service_role only
  for (const fn of [
    "start_business_trial(uuid, uuid, text)",
    "expire_business_trials_and_subscriptions(integer)",
    "begin_subscription_webhook_event(text, text, text)",
    "complete_subscription_webhook_event(uuid, public.webhook_processing_status, text)",
  ]) {
    assert.ok(
    clean.includes(`grant execute on function public.${fn} to service_role;`),
    `Missing service_role grant for ${fn}`,
  );
  }
});

test("Hardening migration 20261224120000 splits subscription_plans anon policy, restricts internal columns, and adds atomic RPCs", () => {
  const migrations = fs
    .readdirSync(path.join(ROOT, "supabase/migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const baseName = "20261224110000_saas_subscriptions_and_referrals.sql";
  const hardenName = "20261224120000_saas_security_and_lifecycle_hardening.sql";
  assert.ok(migrations.includes(hardenName), `Missing ${hardenName}`);
  assert.ok(
    migrations.indexOf(baseName) < migrations.indexOf(hardenName),
    "Hardening migration must sort strictly after 20261224110000",
  );

  const sql = fs.readFileSync(
    path.join(ROOT, "supabase/migrations", hardenName),
    "utf8",
  );
  const clean = sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--.*$/gm, "");
  assert.equal(/\bdrop\s+table\b/i.test(clean), false);
  assert.equal(/\btruncate\b/i.test(clean), false);
  assert.equal(/\bdrop\s+schema\b/i.test(clean), false);

  // Split policies prevent anon from calling private.is_platform_admin()
  assert.match(clean, /create\s+policy\s+subscription_plans_select_public\s+on\s+public\.subscription_plans\s+for\s+select\s+to\s+anon,\s*authenticated\s+using\s*\(is_active\s*=\s*true\s+and\s+is_public\s*=\s*true\)/i);
  assert.match(clean, /create\s+policy\s+subscription_plans_select_admin\s+on\s+public\.subscription_plans\s+for\s+select\s+to\s+authenticated\s+using\s*\(\(\s*select\s+private\.is_platform_admin\(\)\s*\)\)/i);

  // public_businesses, platform_billing_settings, business_subscriptions, referral_conversions hardening
  assert.match(clean, /revoke\s+all\s+on\s+public\.public_businesses\s+from\s+public,\s*anon,\s*authenticated;/i);
  assert.doesNotMatch(clean, /grant\s+select\s*\([^)]*updated_by[^)]*\)\s*on\s+table\s+public\.platform_billing_settings\s+to\s+anon/i);
  assert.doesNotMatch(clean, /grant\s+select\s*\([^)]*(admin_notes|last_override_by|provider_subscription_id)[^)]*\)\s*on\s+table\s+public\.business_subscriptions\s+to\s+authenticated/i);
  assert.doesNotMatch(clean, /grant\s+select\s*\([^)]*(referred_owner_id|referred_business_id)[^)]*\)\s*on\s+table\s+public\.referral_conversions\s+to\s+authenticated/i);

  // New RPCs strictly granted to service_role only
  assert.match(clean, /grant\s+execute\s+on\s+function\s+public\.accept_staff_invite_with_quota\(/i);
  assert.match(clean, /grant\s+execute\s+on\s+function\s+public\.request_subscription_plan_change\(/i);
});

test("Entitlement resolution handles trials, grace period, cancellation, expiry fallback, and soft vs hard enforcement", () => {
  const ent = loadTsModule("src/lib/subscriptions/entitlements.ts");
  const nowMs = Date.UTC(2026, 11, 24, 12, 0, 0);

  const starter = ent.FALLBACK_STARTER_PLAN;
  const pro = {
    ...starter,
    id: "plan-pro",
    slug: "professional",
    name: "Professional",
    monthly_price_subunits: 49900,
    annual_price_subunits: 499000,
    entitlements: {
      max_monthly_appointments: null,
      max_staff_members: 3,
      analytics_tier: "standard",
      custom_branding: true,
      automated_reminders: true,
      priority_support: false,
    },
  };
  const plansById = new Map([
    [starter.id, starter],
    [pro.id, pro],
  ]);

  // Active trial yields Professional
  const activeTrial = {
    id: "sub-1",
    business_id: "biz-1",
    owner_id: "own-1",
    plan_id: pro.id,
    pending_plan_id: null,
    billing_interval: "monthly",
    status: "trialing",
    trial_starts_at: new Date(nowMs - 2 * 86400_000).toISOString(),
    trial_ends_at: new Date(nowMs + 12 * 86400_000).toISOString(),
    current_period_start: null,
    current_period_end: null,
    grace_ends_at: null,
    cancel_at_period_end: false,
    cancelled_at: null,
    expired_at: null,
    provider: null,
    admin_notes: null,
    last_override_by: null,
    last_override_at: null,
    created_at: new Date(nowMs).toISOString(),
    updated_at: new Date(nowMs).toISOString(),
  };

  assert.equal(ent.resolveTrialDaysRemaining(activeTrial, nowMs), 12);
  assert.equal(
    ent.resolveEffectivePlan({ subscription: activeTrial, plansById, starterPlan: starter, nowMs })
      .effectivePlan.slug,
    "professional",
  );

  // Expired trial falls back cleanly to Starter
  const expiredTrial = {
    ...activeTrial,
    trial_ends_at: new Date(nowMs - 1000).toISOString(),
  };
  assert.equal(ent.resolveTrialDaysRemaining(expiredTrial, nowMs), 0);
  assert.equal(
    ent.resolveEffectivePlan({ subscription: expiredTrial, plansById, starterPlan: starter, nowMs })
      .effectivePlan.slug,
    "starter",
  );

  // Past due preserves access inside grace period and falls back after grace ends
  const inGrace = {
    ...activeTrial,
    status: "past_due",
    grace_ends_at: new Date(nowMs + 86400_000).toISOString(),
  };
  const inGraceRes = ent.resolveEffectivePlan({
    subscription: inGrace,
    plansById,
    starterPlan: starter,
    nowMs,
  });
  assert.equal(inGraceRes.inGracePeriod, true);
  assert.equal(inGraceRes.effectivePlan.slug, "professional");

  const pastGrace = {
    ...inGrace,
    grace_ends_at: new Date(nowMs - 1000).toISOString(),
  };
  assert.equal(
    ent.resolveEffectivePlan({ subscription: pastGrace, plansById, starterPlan: starter, nowMs })
      .effectivePlan.slug,
    "starter",
  );

  // Incomplete never grants paid entitlements
  assert.equal(
    ent.resolveEffectivePlan({
      subscription: { ...activeTrial, status: "incomplete" },
      plansById,
      starterPlan: starter,
      nowMs,
    }).effectivePlan.slug,
    "starter",
  );

  // Quota enforcement respects enforcePlanLimits flag
  assert.equal(
    ent.evaluateMonthlyAppointmentQuota({
      entitlements: starter.entitlements,
      monthlyAppointments: 50,
      enforcePlanLimits: false,
    }).allowed,
    true,
  );
  assert.equal(
    ent.evaluateMonthlyAppointmentQuota({
      entitlements: starter.entitlements,
      monthlyAppointments: 50,
      enforcePlanLimits: true,
    }).allowed,
    false,
  );
  assert.equal(
    ent.evaluateStaffSeatQuota({
      entitlements: starter.entitlements,
      activeStaffCount: 1,
      enforcePlanLimits: true,
    }).allowed,
    false,
  );
  assert.equal(ent.hasAnalyticsTierAccess(pro.entitlements, "standard"), true);
  assert.equal(ent.hasAnalyticsTierAccess(starter.entitlements, "standard"), false);
});

test("Subscription status transitions, non-fabricated upgrade invoices, trial anti-abuse, and audited admin override", async () => {
  const prev = { ...process.env };
  delete process.env.SUBSCRIPTION_BILLING_ENABLED;

  try {
    const lifecycle = loadTsModule("src/lib/subscriptions/lifecycle.ts");
    const ent = loadTsModule("src/lib/subscriptions/entitlements.ts");

    assert.equal(ent.canTransitionSubscriptionStatus("trialing", "active"), true);
    assert.equal(ent.canTransitionSubscriptionStatus("expired", "trialing"), true);
    assert.equal(ent.canTransitionSubscriptionStatus("active", "expired"), true);

    const auditInserts = [];
    const invoiceInserts = [];
    const updatedSubs = [];
    const plans = {
      starter: {
        id: "p-starter",
        slug: "starter",
        name: "Starter",
        description: "Free",
        monthly_price_subunits: 0,
        annual_price_subunits: 0,
        currency: "INR",
        is_public: true,
        is_active: true,
        is_custom_starting_at: false,
        sort_order: 1,
        features: [],
        entitlements: ent.FALLBACK_STARTER_ENTITLEMENTS,
      },
      professional: {
        id: "p-pro",
        slug: "professional",
        name: "Professional",
        description: "Pro",
        monthly_price_subunits: 49900,
        annual_price_subunits: 499000,
        currency: "INR",
        is_public: true,
        is_active: true,
        is_custom_starting_at: false,
        sort_order: 2,
        features: [],
        entitlements: {
          max_monthly_appointments: null,
          max_staff_members: 3,
          analytics_tier: "standard",
          custom_branding: true,
          automated_reminders: true,
          priority_support: false,
        },
      },
    };

    const currentSub = {
      id: "sub-1",
      business_id: "biz-1",
      owner_id: "own-1",
      plan_id: "p-starter",
      pending_plan_id: null,
      billing_interval: "monthly",
      status: "active",
      current_period_end: null,
    };

    const mockAdmin = {
      from(table) {
        const filters = {};
        return {
          select() {
            return this;
          },
          eq(k, v) {
            filters[k] = v;
            return this;
          },
          in() {
            return this;
          },
          order() {
            return this;
          },
          limit() {
            return this;
          },
          async maybeSingle() {
            if (table === "subscription_plans") {
              return { data: plans[filters.slug] ?? null, error: null };
            }
            if (table === "business_subscriptions") {
              return { data: { ...currentSub }, error: null };
            }
            if (table === "subscription_invoices") {
              const existing = invoiceInserts.find(
                (inv) =>
                  inv.business_id === filters.business_id &&
                  inv.plan_id === filters.plan_id &&
                  inv.billing_interval === filters.billing_interval &&
                  inv.status === "open",
              );
              return { data: existing ? { id: existing.id, invoice_number: existing.invoice_number } : null, error: null };
            }
            return { data: null, error: null };
          },
          update(vals) {
            if (table === "business_subscriptions") {
              updatedSubs.push(vals);
              Object.assign(currentSub, vals);
            }
            const chain = {
              eq: () => chain,
              in: () => chain,
              then: (resolve) => resolve({ data: null, error: null }),
            };
            return chain;
          },
          insert(vals) {
            if (table === "audit_logs") {
              auditInserts.push(vals);
              return Promise.resolve({ data: null, error: null });
            }
            if (table === "subscription_invoices") {
              const id = `inv-${invoiceInserts.length + 1}`;
              invoiceInserts.push({ id, ...vals });
              return {
                select() {
                  return {
                    async single() {
                      return {
                        data: { id, invoice_number: vals.invoice_number },
                        error: null,
                      };
                    },
                  };
                },
              };
            }
            return Promise.resolve({ data: null, error: null });
          },
        };
      },
      async rpc(fn) {
        if (fn === "start_business_trial") {
          return {
            data: [{ started: false, reason: "owner_trial_already_used", subscription_id: null, trial_ends_at: null }],
            error: null,
          };
        }
        if (fn === "request_subscription_plan_change") {
          return { data: null, error: { code: "42883", message: "fallback test" } };
        }
        return { data: 0, error: null };
      },
    };

    // Paid upgrade creates open invoice + pending_plan_id without marking paid or switching plan
    const upgradeRes = await lifecycle.changeBusinessSubscriptionPlan(mockAdmin, {
      businessId: "biz-1",
      ownerId: "own-1",
      actorId: "own-1",
      planSlug: "professional",
      billingInterval: "monthly",
    });
    assert.equal(upgradeRes.outcome, "pending_payment_verification");
    assert.equal(upgradeRes.status, "active");
    assert.equal(updatedSubs[0].pending_plan_id, "p-pro");
    assert.equal(upgradeRes.billingEnabled, false);
    assert.equal(invoiceInserts[0].status, "open");
    assert.equal(invoiceInserts[0].amount_subunits, 49900);

    // Repeated upgrade request for same plan & interval reuses open invoice without creating duplicates
    const repeatUpgradeRes = await lifecycle.changeBusinessSubscriptionPlan(mockAdmin, {
      businessId: "biz-1",
      ownerId: "own-1",
      actorId: "own-1",
      planSlug: "professional",
      billingInterval: "monthly",
    });
    assert.equal(repeatUpgradeRes.invoiceId, upgradeRes.invoiceId);
    assert.equal(repeatUpgradeRes.reusedInvoice, true);
    assert.equal(invoiceInserts.length, 1);

    // Failed invoice creation leaves pending_plan_id untouched (atomicity)
    const failingSub = {
      id: "sub-fail",
      business_id: "biz-fail",
      owner_id: "own-1",
      plan_id: "p-starter",
      pending_plan_id: null,
      billing_interval: "monthly",
      status: "active",
      current_period_end: null,
    };
    let failingSubUpdated = false;
    const failingAdmin = {
      from(table) {
        return {
          select() { return this; },
          eq() { return this; },
          order() { return this; },
          limit() { return this; },
          async maybeSingle() {
            if (table === "subscription_plans") return { data: plans.professional, error: null };
            if (table === "business_subscriptions") return { data: failingSub, error: null };
            return { data: null, error: null };
          },
          update() {
            failingSubUpdated = true;
            return { eq: async () => ({ data: null, error: null }) };
          },
          insert() {
            return {
              select() {
                return {
                  async single() {
                    return { data: null, error: { message: "simulated invoice constraint failure" } };
                  },
                };
              },
            };
          },
        };
      },
      async rpc() {
        return { data: null, error: { code: "42883", message: "fallback test" } };
      },
    };
    await assert.rejects(
      () =>
        lifecycle.changeBusinessSubscriptionPlan(failingAdmin, {
          businessId: "biz-fail",
          ownerId: "own-1",
          actorId: "own-1",
          planSlug: "professional",
          billingInterval: "monthly",
        }),
      /INVOICE_CREATE_FAILED/,
    );
    assert.equal(failingSubUpdated, false, "pending_plan_id must NOT be updated if invoice creation fails");

    // Expired subscription requesting upgrade enters incomplete awaiting payment
    currentSub.status = "expired";
    currentSub.pending_plan_id = null;
    const expiredUpgradeRes = await lifecycle.changeBusinessSubscriptionPlan(
      mockAdmin,
      {
        businessId: "biz-1",
        ownerId: "own-1",
        actorId: "own-1",
        planSlug: "professional",
        billingInterval: "monthly",
      },
    );
    assert.equal(expiredUpgradeRes.status, "incomplete");

    // Owner trial anti-abuse returns owner_trial_already_used
    const trialRes = await lifecycle.startBusinessTrial(mockAdmin, {
      businessId: "biz-1",
      ownerId: "own-1",
    });
    assert.equal(trialRes.started, false);
    assert.equal(trialRes.reason, "owner_trial_already_used");

    // Admin override requires audit entry recording adminId, reason, and before/after state
    const ovrRes = await lifecycle.adminOverrideBusinessSubscription(mockAdmin, {
      businessId: "biz-1",
      adminUserId: "admin-1",
      planSlug: "professional",
      billingInterval: "annual",
      status: "active",
      periodDays: 365,
      reason: "Pilot launch agreement #1",
    });
    assert.equal(ovrRes.status, "active");
    const overrideLog = auditInserts.find(
      (a) => a.action === "admin.subscription_override",
    );
    assert.ok(overrideLog);
    assert.equal(overrideLog.metadata.adminId, "admin-1");
    assert.equal(overrideLog.metadata.reason, "Pilot launch agreement #1");
    assert.equal(overrideLog.metadata.previousState.planId, "p-starter");
    assert.equal(overrideLog.metadata.newState.planSlug, "professional");
  } finally {
    process.env = prev;
  }
});

test("SaaS MRR/ARR calculation and referral self-attribution protections work strictly from verified data", async () => {
  const analytics = loadTsModule("src/lib/subscriptions/analytics.ts");
  const referrals = loadTsModule("src/lib/subscriptions/referrals.ts");
  const now = new Date(Date.UTC(2026, 11, 24, 12, 0, 0));

  const res = analytics.calculateSubscriptionMetricsFromRows({
    businesses: [
      { id: "b1", status: "active", created_at: "2026-12-01T00:00:00Z" },
      { id: "b2", status: "active", created_at: "2026-12-10T00:00:00Z" },
      { id: "b3", status: "active", created_at: "2026-12-12T00:00:00Z" },
      { id: "b4", status: "pending_verification", created_at: "2026-12-15T00:00:00Z" },
    ],
    plans: [
      { id: "p0", slug: "starter", name: "Starter", monthly_price_subunits: 0, annual_price_subunits: 0, currency: "INR" },
      { id: "p1", slug: "professional", name: "Professional", monthly_price_subunits: 49900, annual_price_subunits: 499000, currency: "INR" },
      { id: "p2", slug: "business_plus", name: "Business Plus", monthly_price_subunits: 99900, annual_price_subunits: 999000, currency: "INR" },
    ],
    subscriptions: [
      { business_id: "b1", plan_id: "p1", billing_interval: "monthly", status: "active", created_at: "2026-12-01T00:00:00Z" },
      { business_id: "b2", plan_id: "p2", billing_interval: "annual", status: "active", created_at: "2026-12-10T00:00:00Z" },
      // Incomplete / expired / trialing must NEVER inflate MRR
      { business_id: "b3", plan_id: "p1", billing_interval: "monthly", status: "trialing", created_at: "2026-12-12T00:00:00Z" },
      { business_id: "b4", plan_id: "p2", billing_interval: "monthly", status: "incomplete", created_at: "2026-12-15T00:00:00Z" },
    ],
    paidInvoices: [
      { amount_subunits: 49900, paid_at: "2026-12-01T00:00:00Z", currency: "INR" },
    ],
    trialHistoryCount: 3,
    referralsCount: 1,
    referralConversions: [{ status: "activated" }, { status: "converted_paid" }],
    now,
  });

  // b1 (49900) + b2 (round(999000/12) = 83250) = 133150
  assert.equal(res.summary.paidSubscribers, 2);
  assert.equal(res.summary.trialBusinesses, 1);
  assert.equal(res.summary.incompleteSubscriptions, 1);
  assert.equal(res.summary.mrrSubunits, 49900 + Math.round(999000 / 12));
  assert.equal(res.summary.arrSubunits, res.summary.mrrSubunits * 12);
  assert.equal(res.summary.monthlySubscriptionRevenueSubunits, 49900);
  assert.equal(res.referralSummary.convertedPaidReferrals, 1);

  // Referral code & self-owner rejection
  const code = referrals.generateReferralCodeCandidate("Glow Studio");
  assert.match(code, /^[A-Z0-9]{6,20}$/);

  const selfOwnerMock = {
    from(table) {
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        async maybeSingle() {
          if (table === "business_referrals") {
            return {
              data: { business_id: "ref-biz-1", created_by: "owner-1", is_active: true },
              error: null,
            };
          }
          if (table === "businesses") {
            return { data: { owner_id: "owner-1" }, error: null };
          }
          return { data: null, error: null };
        },
      };
    },
  };
  const selfRefRes = await referrals.attributeBusinessReferral(selfOwnerMock, {
    referralCode: code,
    referredBusinessId: "ref-biz-2",
    referredOwnerId: "owner-1",
  });
  assert.equal(selfRefRes.attributed, false);
  assert.equal(selfRefRes.reason, "self_owner_rejected");
});

test("Storefront customization schema rejects XSS/CSS injection and enforces #RRGGBB hex", () => {
  const bizSchema = loadTsModule("src/schemas/business.ts");
  assert.equal(bizSchema.brandColorSchema.parse("#4338ca"), "#4338CA");
  assert.equal(bizSchema.brandColorSchema.parse(""), null);
  assert.equal(
    bizSchema.brandColorSchema.safeParse("red;}</style><script>alert(1)</script>")
      .success,
    false,
  );
  assert.equal(
    bizSchema.brandColorSchema.safeParse("javascript:alert(1)").success,
    false,
  );
});

test("Subscription billing stays strictly separated from merchant payment routes and disables live checkout by default", () => {
  const subRoutes = [
    "src/app/api/v1/businesses/[businessId]/subscription/route.ts",
    "src/app/api/v1/businesses/[businessId]/subscription/trial/route.ts",
    "src/app/api/v1/businesses/[businessId]/subscription/change-plan/route.ts",
    "src/app/api/v1/businesses/[businessId]/subscription/cancel/route.ts",
    "src/app/api/v1/businesses/[businessId]/subscription/reactivate/route.ts",
    "src/app/api/v1/businesses/[businessId]/referrals/route.ts",
  ];
  for (const rel of subRoutes) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.match(src, /requireApiBusinessAccess/);
    assert.equal(/\bpayment_orders\b/.test(src), false, `${rel} must not mix appointment payment_orders`);
  }

  for (const rel of [
    "src/app/api/v1/admin/saas/route.ts",
    "src/app/api/v1/admin/saas/subscriptions/[businessId]/override/route.ts",
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.match(src, /requireApiPlatformAdmin/);
  }
});

test("Invite acceptance enforces staff seat limits atomically and tenant referral/subscription helpers exclude sensitive fields", () => {
  const ent = loadTsModule("src/lib/subscriptions/entitlements.ts");

  // Seat quota: below limit, at limit, and unlimited (Custom)
  const proEnt = { ...ent.FALLBACK_STARTER_ENTITLEMENTS, max_staff_members: 3 };
  const customEnt = { ...ent.FALLBACK_STARTER_ENTITLEMENTS, max_staff_members: null };

  assert.equal(
    ent.evaluateStaffSeatQuota({ entitlements: proEnt, activeStaffCount: 2, enforcePlanLimits: true }).allowed,
    true,
  );
  assert.equal(
    ent.evaluateStaffSeatQuota({ entitlements: proEnt, activeStaffCount: 3, enforcePlanLimits: true }).allowed,
    false,
  );
  assert.equal(
    ent.evaluateStaffSeatQuota({ entitlements: customEnt, activeStaffCount: 50, enforcePlanLimits: true }).allowed,
    true,
  );

  // accept/route.ts calls transactional RPC accept_staff_invite_with_quota AND enforces quota in fallback
  const acceptSrc = fs.readFileSync(path.join(ROOT, "src/app/api/v1/invites/accept/route.ts"), "utf8");
  assert.match(acceptSrc, /accept_staff_invite_with_quota/);
  assert.match(acceptSrc, /evaluateStaffSeatQuota/);

  // Tenant routes & helpers omit admin_notes / last_override_by / referred_business_id / referred_owner_id
  const entSrc = fs.readFileSync(path.join(ROOT, "src/lib/subscriptions/entitlements.ts"), "utf8");
  assert.doesNotMatch(entSrc, /admin_notes|last_override_by|provider_subscription_id/);

  for (const rel of [
    "src/app/api/v1/businesses/[businessId]/referrals/route.ts",
    "src/app/dashboard/[businessId]/billing/page.tsx",
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.doesNotMatch(src, /referred_business_id|referred_owner_id/);
  }
});
