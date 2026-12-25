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
  const migrationName = "20261224190646_saas_subscriptions_and_referrals.sql";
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

test("Hardening migration 20261224190752 splits subscription_plans anon policy, restricts internal columns, and adds atomic RPCs", () => {
  const migrations = fs
    .readdirSync(path.join(ROOT, "supabase/migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const baseName = "20261224190646_saas_subscriptions_and_referrals.sql";
  const hardenName = "20261224190752_saas_security_and_lifecycle_hardening.sql";
  assert.ok(migrations.includes(hardenName), `Missing ${hardenName}`);
  assert.ok(
    migrations.indexOf(baseName) < migrations.indexOf(hardenName),
    "Hardening migration must sort strictly after 20261224190646",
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
    "src/app/api/v1/businesses/[businessId]/subscription/invoices/[invoiceId]/cancel/route.ts",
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

test("Pending invoice cancellation enforces eligibility, active payment guard, atomic CAS, and resets incomplete Starter sub", async () => {
  const lifecycle = loadTsModule("src/lib/subscriptions/lifecycle.ts");
  const uiHelpers = loadTsModule("src/lib/subscriptions/ui-helpers.ts");
  const publicEnv = loadTsModule("src/schemas/env.ts");

  assert.equal(uiHelpers.isInvoiceCancellable({ status: "open", paid_at: null }), true);
  assert.equal(uiHelpers.isInvoiceCancellable({ status: "open", paid_at: "2026-12-20T00:00:00Z" }), false);
  assert.equal(uiHelpers.isInvoiceCancellable({ status: "paid", paid_at: "2026-12-20T00:00:00Z" }), false);
  assert.equal(uiHelpers.isInvoiceCancellable({ status: "void", paid_at: null }), false);
  assert.equal(uiHelpers.isInvoiceCancellable({ status: "uncollectible", paid_at: null }), false);

  // Support destination never fabricates an email when unconfigured
  assert.equal(uiHelpers.resolveSupportDestination({ supportEmail: "", supportUrl: "" }), null);
  assert.deepEqual(
    uiHelpers.resolveSupportDestination({ supportEmail: "billing@slotwise.test", supportUrl: null }),
    { href: "mailto:billing@slotwise.test", label: "Email billing@slotwise.test", kind: "email" },
  );
  const envSupport = publicEnv.getPublicSupportConfig();
  assert.equal(typeof envSupport, "object");

  const auditLogs = [];
  const state = {
    invoice: {
      id: "inv-open-1",
      invoice_number: "SW-20261225-ABC123",
      business_id: "biz-1",
      subscription_id: "sub-1",
      plan_id: "plan-pro",
      status: "open",
      paid_at: null,
      provider_invoice_id: null,
      metadata: { requestedBy: "own-1" },
    },
    attempts: [],
    subscription: {
      id: "sub-1",
      business_id: "biz-1",
      plan_id: "plan-starter",
      pending_plan_id: "plan-pro",
      status: "incomplete",
    },
    remainingOpenAfterVoid: [],
    simulateCasRace: false,
    simulateAttemptsQueryError: false,
  };

  function createMockAdmin() {
    return {
      from(table) {
        const filters = {};
        return {
          select() { return this; },
          eq(k, v) { filters[k] = v; return this; },
          in() { return this; },
          limit() { return this; },
          is() { return this; },
          then(resolve) {
            if (table === "subscription_payment_attempts") {
              if (state.simulateAttemptsQueryError) {
                return resolve({ data: null, error: { message: "db timeout" } });
              }
              return resolve({ data: state.attempts, error: null });
            }
            return resolve({ data: null, error: null });
          },
          async maybeSingle() {
            if (table === "subscription_invoices") {
              if (filters.status === "open" && filters.subscription_id) {
                return { data: state.remainingOpenAfterVoid[0] ?? null, error: null };
              }
              const match =
                state.invoice &&
                state.invoice.id === filters.id &&
                state.invoice.business_id === filters.business_id;
              return { data: match ? { ...state.invoice } : null, error: null };
            }
            if (table === "business_subscriptions") {
              return { data: { ...state.subscription }, error: null };
            }
            if (table === "subscription_plans") {
              return { data: { monthly_price_subunits: 0 }, error: null };
            }
            return { data: null, error: null };
          },
          update(vals) {
            if (table === "subscription_invoices") {
              let updateIsNullPaidAt = false;
              return {
                eq() { return this; },
                is(k, v) {
                  if (k === "paid_at" && v === null) updateIsNullPaidAt = true;
                  return this;
                },
                select() {
                  return {
                    async maybeSingle() {
                      if (
                        state.simulateCasRace ||
                        state.invoice.status !== "open" ||
                        state.invoice.paid_at !== null ||
                        !updateIsNullPaidAt
                      ) {
                        return { data: null, error: null };
                      }
                      state.invoice.status = vals.status;
                      state.invoice.metadata = vals.metadata;
                      return {
                        data: {
                          id: state.invoice.id,
                          invoice_number: state.invoice.invoice_number,
                          status: "void",
                        },
                        error: null,
                      };
                    },
                  };
                },
              };
            }
            if (table === "business_subscriptions") {
              Object.assign(state.subscription, vals);
              const chain = {
                eq: () => chain,
                then: (resolve) => resolve({ data: null, error: null }),
              };
              return chain;
            }
            return { eq: async () => ({ data: null, error: null }) };
          },
          async insert(vals) {
            if (table === "audit_logs") auditLogs.push(vals);
            return { data: null, error: null };
          },
        };
      },
    };
  }

  // Eligible open invoice succeeds, clears pending_plan_id, restores Starter active status, logs audit
  const cancelRes = await lifecycle.cancelPendingSubscriptionInvoice(createMockAdmin(), {
    businessId: "biz-1",
    invoiceId: "inv-open-1",
    actorId: "own-1",
    reason: "Selected wrong interval",
  });
  assert.equal(cancelRes.status, "void");
  assert.equal(state.invoice.status, "void");
  assert.equal(state.subscription.pending_plan_id, null);
  assert.equal(state.subscription.status, "active");
  assert.equal(auditLogs.at(-1)?.action, "subscription.invoice_cancelled");

  // Duplicate / already-cancelled invoice fails closed cleanly
  await assert.rejects(
    () =>
      lifecycle.cancelPendingSubscriptionInvoice(createMockAdmin(), {
        businessId: "biz-1",
        invoiceId: "inv-open-1",
        actorId: "own-1",
      }),
    /INVOICE_INELIGIBLE/,
  );

  // Paid invoice cannot be cancelled
  state.invoice.status = "paid";
  state.invoice.paid_at = "2026-12-24T00:00:00Z";
  await assert.rejects(
    () =>
      lifecycle.cancelPendingSubscriptionInvoice(createMockAdmin(), {
        businessId: "biz-1",
        invoiceId: "inv-open-1",
        actorId: "own-1",
      }),
    /INVOICE_INELIGIBLE/,
  );

  // Open invoice with active payment attempt is blocked with support handoff error
  state.invoice.status = "open";
  state.invoice.paid_at = null;
  state.attempts = [{ id: "att-1", status: "pending" }];
  await assert.rejects(
    () =>
      lifecycle.cancelPendingSubscriptionInvoice(createMockAdmin(), {
        businessId: "biz-1",
        invoiceId: "inv-open-1",
        actorId: "own-1",
      }),
    /INVOICE_HAS_ACTIVE_PAYMENT/,
  );

  // Backend query failure fails closed before mutating
  state.attempts = [];
  state.simulateAttemptsQueryError = true;
  await assert.rejects(
    () =>
      lifecycle.cancelPendingSubscriptionInvoice(createMockAdmin(), {
        businessId: "biz-1",
        invoiceId: "inv-open-1",
        actorId: "own-1",
      }),
    /INVOICE_CHECK_FAILED/,
  );
  state.simulateAttemptsQueryError = false;

  // Concurrent CAS race fails closed with INVOICE_STATE_CHANGED
  state.simulateCasRace = true;
  await assert.rejects(
    () =>
      lifecycle.cancelPendingSubscriptionInvoice(createMockAdmin(), {
        businessId: "biz-1",
        invoiceId: "inv-open-1",
        actorId: "own-1",
      }),
    /INVOICE_STATE_CHANGED/,
  );

  const billingSrc = fs.readFileSync(
    path.join(ROOT, "src/components/dashboard/billing-manager.tsx"),
    "utf8",
  );
  assert.match(billingSrc, /Pending Upgrade Requests/);
  assert.match(billingSrc, /subscription\/invoices\/\$\{inv\.id\}\/cancel/);
  assert.match(billingSrc, /Pending Activation \(Not Paid\)/);
});

test("Cancellation confirmation, scheduled downgrade notice, and authoritative trial CTA guard", () => {
  const uiHelpers = loadTsModule("src/lib/subscriptions/ui-helpers.ts");
  const billingSrc = fs.readFileSync(
    path.join(ROOT, "src/components/dashboard/billing-manager.tsx"),
    "utf8",
  );
  const trialRouteSrc = fs.readFileSync(
    path.join(ROOT, "src/app/api/v1/businesses/[businessId]/subscription/trial/route.ts"),
    "utf8",
  );

  // Cancellation requires Dialog confirmation instead of immediate fire-on-click
  assert.match(billingSrc, /Confirm subscription cancellation/);
  assert.match(billingSrc, /setCancelDialogOpen\(true\)/);
  assert.match(billingSrc, /Confirm Cancellation/);

  // Scheduled downgrade notice formats server-provided target plan and period end date
  const notice = uiHelpers.getScheduledPlanChangeNotice({
    subscription: {
      cancel_at_period_end: true,
      current_period_end: "2027-01-15T00:00:00Z",
      status: "active",
    },
    pendingPlanName: "Starter",
    effectivePlanName: "Professional",
  });
  assert.ok(notice);
  assert.match(notice, /^Your plan is scheduled to change to Starter on /);

  // Null when cancel_at_period_end is false
  assert.equal(
    uiHelpers.getScheduledPlanChangeNotice({
      subscription: {
        cancel_at_period_end: false,
        current_period_end: "2027-01-15T00:00:00Z",
        status: "active",
      },
      pendingPlanName: "Starter",
      effectivePlanName: "Professional",
    }),
    null,
  );

  // Trial CTA hidden when already active on paid plan, trialing, exhausted history, or blocked
  const nowMs = Date.UTC(2026, 11, 25, 0, 0, 0);
  const baseSub = {
    status: "active",
    cancel_at_period_end: false,
    current_period_end: "2027-01-25T00:00:00Z",
  };
  assert.equal(
    uiHelpers.canShowTrialCta({
      isOwner: true,
      schemaReady: true,
      trialEligibleForOwner: true,
      businessStatus: "active",
      subscription: baseSub,
      effectivePlanMonthlySubunits: 49900,
      nowMs,
    }),
    false,
  );
  assert.equal(
    uiHelpers.canShowTrialCta({
      isOwner: true,
      schemaReady: true,
      trialEligibleForOwner: false,
      businessStatus: "active",
      subscription: baseSub,
      effectivePlanMonthlySubunits: 0,
      nowMs,
    }),
    false,
  );
  assert.equal(
    uiHelpers.canShowTrialCta({
      isOwner: true,
      schemaReady: true,
      trialEligibleForOwner: true,
      businessStatus: "active",
      subscription: { ...baseSub, status: "trialing" },
      effectivePlanMonthlySubunits: 49900,
      nowMs,
    }),
    false,
  );
  assert.equal(
    uiHelpers.canShowTrialCta({
      isOwner: true,
      schemaReady: true,
      trialEligibleForOwner: true,
      businessStatus: "active",
      subscription: baseSub,
      effectivePlanMonthlySubunits: 0,
      nowMs,
    }),
    true,
  );

  // Backend trial endpoint enforces owner_trial_history server-side
  assert.match(trialRouteSrc, /owner_trial_already_used/);
  assert.match(trialRouteSrc, /active_paid_subscription/);
});

test("Pricing deep-linking resolves validated owner billing paths, preserves signup intent, and blocks open redirects", () => {
  const uiHelpers = loadTsModule("src/lib/subscriptions/ui-helpers.ts");
  const { sanitizeNextPath } = loadTsModule("src/lib/auth/redirect.ts");

  // Existing business owner links directly to business billing with validated plan
  assert.equal(
    uiHelpers.buildPricingPlanHref({
      planSlug: "professional",
      interval: "annual",
      isSignedIn: true,
      hasBusiness: true,
      primaryBusinessId: "biz-123",
    }),
    "/dashboard/biz-123/billing?plan=professional&interval=annual",
  );

  // Signed-out user preserves selected plan & trial intent for professional only
  assert.equal(
    uiHelpers.buildPricingPlanHref({
      planSlug: "professional",
      interval: "monthly",
      isSignedIn: false,
      hasBusiness: false,
    }),
    "/auth/signup?plan=professional&interval=monthly&trial=1",
  );
  assert.equal(
    uiHelpers.buildPricingPlanHref({
      planSlug: "business_plus",
      interval: "annual",
      isSignedIn: false,
      hasBusiness: false,
    }),
    "/auth/signup?plan=business_plus&interval=annual",
  );

  // Invalid plan identifiers are rejected cleanly
  assert.equal(uiHelpers.normalizePublicPlanSlug("enterprise_hack<script>"), null);
  assert.equal(
    uiHelpers.buildPricingPlanHref({
      planSlug: "fake_plan",
      interval: "monthly",
      isSignedIn: false,
      hasBusiness: false,
    }),
    "/auth/signup",
  );

  // Open redirects are rejected across auth redirects & onboarding paths
  assert.equal(sanitizeNextPath("//evil.example.com", "/account"), "/account");
  assert.equal(sanitizeNextPath("https://evil.example.com", "/account"), "/account");
  assert.equal(sanitizeNextPath("/\\evil.example.com", "/account"), "/account");
  assert.equal(
    uiHelpers.buildOnboardingNextPath({
      plan: "invalid_tier",
      trial: "1",
      ref: "bad!ref",
    }),
    "/onboarding",
  );
  assert.equal(
    uiHelpers.buildOnboardingNextPath({
      plan: "business_plus",
      interval: "annual",
      trial: "1",
      ref: "swab12cd",
    }),
    "/onboarding?plan=business_plus&interval=annual&ref=SWAB12CD",
  );
});

test("Referral sharing builds canonical URLs, validates/prefills codes safely, and prevents self/duplicate attribution", async () => {
  const uiHelpers = loadTsModule("src/lib/subscriptions/ui-helpers.ts");
  const referrals = loadTsModule("src/lib/subscriptions/referrals.ts");

  assert.equal(
    uiHelpers.buildReferralShareUrl(" swab12cd ", "https://slotwise.example.com/dashboard"),
    "https://slotwise.example.com/auth/signup?ref=SWAB12CD",
  );
  assert.equal(uiHelpers.buildReferralShareUrl("bad!", "https://slotwise.example.com"), null);
  assert.equal(uiHelpers.buildReferralShareUrl("SWAB12CD", "javascript:alert(1)"), null);
  assert.equal(uiHelpers.normalizeReferralCodeParam("swab12cd"), "SWAB12CD");
  assert.equal(uiHelpers.normalizeReferralCodeParam("<script>"), null);

  // Invalid / missing / duplicate attribution checks in backend helper
  const invalidRes = await referrals.attributeBusinessReferral({}, {
    referralCode: "xx",
    referredBusinessId: "b2",
    referredOwnerId: "u2",
  });
  assert.deepEqual(invalidRes, { attributed: false, reason: "invalid_format" });

  const dupMock = {
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() {
          if (table === "business_referrals") {
            return { data: { business_id: "b1", created_by: "u1", is_active: true }, error: null };
          }
          if (table === "businesses") {
            return { data: { owner_id: "u1" }, error: null };
          }
          return { data: null, error: null };
        },
        async insert() {
          return { error: { code: "23505", message: "duplicate key" } };
        },
      };
    },
  };
  const dupRes = await referrals.attributeBusinessReferral(dupMock, {
    referralCode: "SWAB12CD",
    referredBusinessId: "b2",
    referredOwnerId: "u2",
  });
  assert.deepEqual(dupRes, { attributed: false, reason: "already_attributed" });

  // Onboarding/Signup avoid insecure browser storage for referral codes
  for (const rel of [
    "src/components/onboarding/onboarding-form.tsx",
    "src/components/auth/signup-form.tsx",
    "src/app/onboarding/page.tsx",
    "src/app/auth/signup/page.tsx",
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.doesNotMatch(src, /localStorage|sessionStorage/);
  }
});

test("Storefront branding gating preserves saved settings on Starter and enforces entitlement + validation on API", () => {
  const settingsRouteSrc = fs.readFileSync(
    path.join(ROOT, "src/app/api/v1/businesses/[businessId]/settings/route.ts"),
    "utf8",
  );
  const settingsFormSrc = fs.readFileSync(
    path.join(ROOT, "src/components/dashboard/business-settings-form.tsx"),
    "utf8",
  );
  const bizSchema = loadTsModule("src/schemas/business.ts");

  // Server checks owner auth & Starter branding policy violation
  assert.match(settingsRouteSrc, /requireApiBusinessAccess\(businessId,\s*\{\s*requireOwner:\s*true\s*\}\)/);
  assert.match(settingsRouteSrc, /overview\.settings\.enforce_plan_limits\s*&&\s*!overview\.entitlements\.custom_branding/);
  assert.match(settingsRouteSrc, /"POLICY_VIOLATION"/);

  // Form locks gated branding controls, deletes branding keys when locked to preserve existing DB values, and shows Upgrade CTA
  assert.match(settingsFormSrc, /Upgrade to \{brandingGate\.requiredPlanName\}/);
  assert.match(settingsFormSrc, /if \(isBrandingLocked\)\s*\{\s*delete payload\.brandColor;/);
  assert.match(settingsFormSrc, /disabled=\{!canEditProfile \|\| isBrandingLocked\}/);

  // Invalid branding values rejected by Zod schema while valid Professional inputs pass
  assert.equal(bizSchema.storefrontLayoutSchema.safeParse("compact").success, true);
  assert.equal(bizSchema.storefrontLayoutSchema.safeParse("invalid_layout").success, false);
  const validPatch = bizSchema.updateBusinessSettingsSchema.safeParse({
    name: "Studio Aura",
    categoryId: "11111111-1111-4111-8111-111111111111",
    timezone: "Asia/Kolkata",
    country: "IN",
    brandColor: "#4338ca",
    storefrontTagline: "Curated grooming sessions",
    storefrontLayout: "compact",
  });
  assert.equal(validPatch.success, true);
  const badTagline = bizSchema.updateBusinessSettingsSchema.safeParse({
    name: "Studio Aura",
    categoryId: "11111111-1111-4111-8111-111111111111",
    timezone: "Asia/Kolkata",
    country: "IN",
    storefrontTagline: "x".repeat(121),
  });
  assert.equal(badTagline.success, false);
});

test("Deterministic subscription date formatting prevents UTC vs IST hydration mismatch", () => {
  const uiHelpers = loadTsModule("src/lib/subscriptions/ui-helpers.ts");

  // 2026-12-24T20:03:49Z is 24 Dec 2026 in UTC and 25 Dec 2026 in Asia/Kolkata (+05:30).
  const boundaryIso = "2026-12-24T20:03:49.000Z";
  assert.equal(uiHelpers.normalizeIanaTimeZone(undefined), "UTC");
  assert.equal(uiHelpers.normalizeIanaTimeZone(""), "UTC");
  assert.equal(uiHelpers.normalizeIanaTimeZone("Invalid/Zone"), "UTC");
  assert.equal(uiHelpers.normalizeIanaTimeZone("Asia/Kolkata"), "Asia/Kolkata");

  assert.equal(uiHelpers.formatSubscriptionDate(boundaryIso), "24 Dec 2026");
  assert.equal(uiHelpers.formatSubscriptionDate(boundaryIso, "UTC"), "24 Dec 2026");
  assert.equal(uiHelpers.formatSubscriptionDate(boundaryIso, "Invalid/Zone"), "24 Dec 2026");
  assert.equal(uiHelpers.formatSubscriptionDate(boundaryIso, "Asia/Kolkata"), "25 Dec 2026");
  assert.equal(uiHelpers.formatSubscriptionDate(null, "Asia/Kolkata"), "—");
  assert.equal(uiHelpers.formatSubscriptionDate("not-a-date", "Asia/Kolkata"), "not-a-date");

  const noticeUtc = uiHelpers.getScheduledPlanChangeNotice({
    subscription: {
      cancel_at_period_end: true,
      current_period_end: boundaryIso,
      status: "active",
    },
    pendingPlanName: "Starter",
    effectivePlanName: "Professional",
    timeZone: "UTC",
  });
  const noticeIst = uiHelpers.getScheduledPlanChangeNotice({
    subscription: {
      cancel_at_period_end: true,
      current_period_end: boundaryIso,
      status: "active",
    },
    pendingPlanName: "Starter",
    effectivePlanName: "Professional",
    timeZone: "Asia/Kolkata",
  });
  assert.match(noticeUtc ?? "", /24 Dec 2026/);
  assert.match(noticeIst ?? "", /25 Dec 2026/);

  const overviewSrc = fs.readFileSync(
    path.join(ROOT, "src/components/dashboard/business-overview.tsx"),
    "utf8",
  );
  const adminTabSrc = fs.readFileSync(
    path.join(ROOT, "src/components/admin/admin-saas-tab.tsx"),
    "utf8",
  );
  assert.doesNotMatch(overviewSrc, /\.toLocaleDateString\(/);
  assert.doesNotMatch(adminTabSrc, /\.toLocaleDateString\(/);
});

test("Atomic invoice cancellation RPC migration and lifecycle integration enforce strict security and lock order", async () => {
  const lifecycle = loadTsModule("src/lib/subscriptions/lifecycle.ts");
  const migrationPath = path.join(
    ROOT,
    "supabase/migrations/20261225192758_atomic_invoice_cancellation_rpc.sql",
  );
  const migrationSql = fs.readFileSync(migrationPath, "utf8");
  const allMigrations = fs
    .readdirSync(path.join(ROOT, "supabase/migrations"))
    .filter((name) => name.endsWith(".sql"))
    .sort();

  assert.ok(
    allMigrations.includes("20261225192758_atomic_invoice_cancellation_rpc.sql"),
  );
  assert.ok(
    allMigrations.indexOf("20261224190752_saas_security_and_lifecycle_hardening.sql") <
      allMigrations.indexOf("20261225192758_atomic_invoice_cancellation_rpc.sql"),
    "Atomic invoice cancellation RPC migration must sort strictly after SaaS hardening",
  );

  assert.match(migrationSql, /create or replace function public\.cancel_pending_subscription_invoice\(/i);
  assert.match(migrationSql, /security invoker/i);
  assert.match(migrationSql, /set search_path = ''/i);
  assert.match(migrationSql, /from public, anon, authenticated;/i);
  assert.match(migrationSql, /to service_role;/i);
  assert.match(migrationSql, /v_business\.owner_id <> p_actor_id/i);
  assert.match(migrationSql, /nullif\(trim\(coalesce\(v_invoice\.provider_invoice_id, ''\)\), ''\) is not null/i);
  assert.match(migrationSql, /spa\.status in \('initiated', 'pending', 'captured'\)/i);

  // Verify deadlock-free lock order: business_subscriptions FOR UPDATE before subscription_invoices FOR UPDATE
  const subLockIdx = migrationSql.search(/from public\.business_subscriptions bs[\s\S]*?for update;/i);
  const invLockIdx = migrationSql.search(/from public\.subscription_invoices si[\s\S]*?for update;/i);
  assert.ok(subLockIdx > 0 && invLockIdx > subLockIdx);

  // Lifecycle uses RPC when deployed and fails closed on non-missing errors without falling back
  let fallbackTouched = false;
  const rpcCalls = [];
  const rpcSuccessAdmin = {
    async rpc(fnName, args) {
      rpcCalls.push({ fnName, args });
      return {
        data: [
          {
            outcome: "cancelled",
            status_code: 200,
            message: "Pending subscription invoice cancelled.",
            invoice_id: "inv-rpc-1",
            invoice_number: "SW-20261225-RPC001",
            status: "void",
          },
        ],
        error: null,
      };
    },
    from() {
      fallbackTouched = true;
      throw new Error("Should not hit table queries when RPC is available");
    },
  };

  const ok = await lifecycle.cancelPendingSubscriptionInvoice(rpcSuccessAdmin, {
    businessId: "biz-1",
    invoiceId: "inv-rpc-1",
    actorId: "own-1",
    reason: "Duplicate request",
  });
  assert.equal(ok.invoiceNumber, "SW-20261225-RPC001");
  assert.equal(ok.status, "void");
  assert.equal(fallbackTouched, false);
  assert.equal(rpcCalls[0].fnName, "cancel_pending_subscription_invoice");

  const rpcForbiddenAdmin = {
    async rpc() {
      return {
        data: [
          {
            outcome: "forbidden",
            status_code: 403,
            message: "FORBIDDEN: Only the business owner can cancel pending subscription requests.",
            invoice_id: null,
            invoice_number: null,
            status: null,
          },
        ],
        error: null,
      };
    },
    from() {
      fallbackTouched = true;
      throw new Error("Unexpected fallback");
    },
  };
  await assert.rejects(
    () =>
      lifecycle.cancelPendingSubscriptionInvoice(rpcForbiddenAdmin, {
        businessId: "biz-1",
        invoiceId: "inv-rpc-1",
        actorId: "staff-2",
      }),
    /FORBIDDEN/,
  );

  const rpcDbErrorAdmin = {
    async rpc() {
      return {
        data: null,
        error: { code: "40P01", message: "deadlock detected" },
      };
    },
    from() {
      fallbackTouched = true;
      throw new Error("Unexpected fallback on non-missing RPC error");
    },
  };
  await assert.rejects(
    () =>
      lifecycle.cancelPendingSubscriptionInvoice(rpcDbErrorAdmin, {
        businessId: "biz-1",
        invoiceId: "inv-rpc-1",
        actorId: "own-1",
      }),
    /INVOICE_CANCEL_FAILED/,
  );
  assert.equal(fallbackTouched, false);

  const cancelRouteSrc = fs.readFileSync(
    path.join(ROOT, "src/app/api/v1/businesses/[businessId]/subscription/invoices/[invoiceId]/cancel/route.ts"),
    "utf8",
  );
  assert.match(cancelRouteSrc, /msg\.includes\("FORBIDDEN"\)[\s\S]*403/);
});

test("Client components do not transitively import server-only subscription or env modules", () => {
  const formatters = loadTsModule("src/lib/subscriptions/formatters.ts");
  assert.equal(formatters.formatInrSubunits(99900, "INR"), "₹999");

  const componentFiles = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
        componentFiles.push(full);
      }
    }
  }
  walk(path.join(ROOT, "src/components"));
  assert.ok(componentFiles.length > 0);

  const forbiddenImportPattern =
    /from\s+["']@\/(?:lib\/subscriptions\/(?:entitlements|lifecycle|referrals)|schemas\/server-env)["']/;
  for (const file of componentFiles) {
    const src = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(
      src,
      forbiddenImportPattern,
      `Forbidden server-module import in ${path.relative(ROOT, file)}`,
    );
  }

  const formattersSrc = fs.readFileSync(
    path.join(ROOT, "src/lib/subscriptions/formatters.ts"),
    "utf8",
  );
  assert.doesNotMatch(formattersSrc, /^\s*import\s/m);
  assert.doesNotMatch(formattersSrc, forbiddenImportPattern);
});
