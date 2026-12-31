import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const { NextRequest } = nodeRequire("next/server");
const ROOT = process.cwd();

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

function makeNextRequest(url, headers = {}) {
  return new NextRequest(url, { headers });
}

test("Auth callback validates OTP types, fails closed on expired/invalid tokens, and blocks open redirects", async () => {
  const verifyCalls = [];
  const codeCalls = [];

  const mocks = {
    "@/lib/supabase/server": {
      async createSupabaseServerClient() {
        return {
          auth: {
            async exchangeCodeForSession(code) {
              codeCalls.push(code);
              return code === "valid_code"
                ? { error: null }
                : { error: { message: "Expired auth code" } };
            },
            async verifyOtp(params) {
              verifyCalls.push(params);
              return params.token_hash === "valid_hash"
                ? { error: null }
                : { error: { message: "Token has expired or is invalid" } };
            },
          },
        };
      },
    },
  };

  const callbackRoute = loadTsModule("src/app/auth/callback/route.ts", mocks);

  // 1. Valid code + hostile protocol-relative open redirect sanitized to /account
  const codeOk = await callbackRoute.GET(
    makeNextRequest(
      "https://slotwise-staging.vercel.app/auth/callback?code=valid_code&next=//evil.example/phish",
    ),
  );
  assert.equal(codeOk.status, 307);
  assert.equal(
    codeOk.headers.get("location"),
    "https://slotwise-staging.vercel.app/account",
  );
  assert.equal(codeOk.headers.get("cache-control"), "private, no-store");

  // 2. Valid recovery token_hash + backslash redirect sanitized to /auth/reset?mode=update
  const recOk = await callbackRoute.GET(
    makeNextRequest(
      "https://slotwise-staging.vercel.app/auth/callback?token_hash=valid_hash&type=recovery&next=/\\evil.com",
    ),
  );
  assert.equal(recOk.status, 307);
  assert.equal(
    recOk.headers.get("location"),
    "https://slotwise-staging.vercel.app/auth/reset?mode=update",
  );
  assert.equal(recOk.headers.get("cache-control"), "private, no-store");

  // 3. Expired/invalid token_hash redirects safely to /auth/login?error=verification_failed
  const expiredRes = await callbackRoute.GET(
    makeNextRequest(
      "https://slotwise-staging.vercel.app/auth/callback?token_hash=expired_hash&type=signup&next=/dashboard",
    ),
  );
  assert.equal(expiredRes.status, 307);
  assert.equal(
    expiredRes.headers.get("location"),
    "https://slotwise-staging.vercel.app/auth/login?error=verification_failed",
  );
  assert.equal(expiredRes.headers.get("cache-control"), "private, no-store");

  // 4. Unsupported OTP type fails closed without calling verifyOtp
  const badTypeCountBefore = verifyCalls.length;
  const badTypeRes = await callbackRoute.GET(
    makeNextRequest(
      "https://slotwise-staging.vercel.app/auth/callback?token_hash=valid_hash&type=sms_spoof",
    ),
  );
  assert.equal(badTypeRes.status, 307);
  assert.equal(verifyCalls.length, badTypeCountBefore);
  assert.equal(
    badTypeRes.headers.get("location"),
    "https://slotwise-staging.vercel.app/auth/login?error=verification_failed",
  );
  assert.equal(codeCalls.length, 1);
});

test("Cron auth and /api/cron/{outbox,reminders} reject missing/bad secrets and run safely with valid CRON_SECRET", async () => {
  const savedCronSecret = process.env.CRON_SECRET;
  const calls = { outbox: 0, reminders: 0, ratePurge: 0, holds: 0, subs: 0 };

  const mocks = {
    "next/server": {
      ...nodeRequire("next/server"),
      async connection() {},
    },
    "@/lib/supabase/admin": {
      createSupabaseAdminClient() {
        return {};
      },
    },
    "@/lib/auth/rate-limit": {
      async cleanupExpiredRateLimitsSafely() {
        calls.ratePurge += 1;
        return 2;
      },
    },
    "@/lib/notifications/outbox": {
      async processNotificationOutbox() {
        calls.outbox += 1;
        return {
          claimed: 1,
          sent: 1,
          failed: 0,
          skipped: 0,
          suppressed: 1,
          blocked: 0,
          results: [],
        };
      },
    },
    "@/lib/notifications/reminders": {
      async runAppointmentReminderJob() {
        calls.reminders += 1;
        return {
          evaluatedAt: new Date().toISOString(),
          window24hScanned: 0,
          window1hScanned: 0,
          enqueuedCustomer24h: 0,
          enqueuedCustomer1h: 0,
          enqueuedOwnerReminders: 0,
          skippedDuplicates: 0,
          skippedOptOutOrInvalid: 0,
        };
      },
    },
    "@/lib/payments/checkout-service": {
      async expireUnpaidAppointmentsSafely() {
        calls.holds += 1;
        return 0;
      },
    },
    "@/lib/payments/types": {
      asPaymentAdminBridge(client) {
        return client;
      },
    },
    "@/lib/subscriptions/lifecycle": {
      async expireBusinessSubscriptionsSafely() {
        calls.subs += 1;
        return 0;
      },
    },
  };

  try {
    const outboxRoute = loadTsModule(
      "src/app/api/cron/outbox/route.ts",
      mocks,
    );
    const remindersRoute = loadTsModule(
      "src/app/api/cron/reminders/route.ts",
      mocks,
    );

    delete process.env.CRON_SECRET;
    const unconfigured = await outboxRoute.GET(
      makeNextRequest("https://slotwise-staging.vercel.app/api/cron/outbox"),
    );
    assert.equal(unconfigured.status, 503);

    process.env.CRON_SECRET = "test-cron-secret-value-staging-only";
    const missingAuth = await remindersRoute.GET(
      makeNextRequest("https://slotwise-staging.vercel.app/api/cron/reminders"),
    );
    assert.equal(missingAuth.status, 401);

    const wrongAuth = await outboxRoute.GET(
      makeNextRequest("https://slotwise-staging.vercel.app/api/cron/outbox", {
        authorization: "Bearer wrong-token",
      }),
    );
    assert.equal(wrongAuth.status, 401);
    assert.equal(calls.outbox, 0);
    assert.equal(calls.reminders, 0);

    const validOutbox = await outboxRoute.GET(
      makeNextRequest("https://slotwise-staging.vercel.app/api/cron/outbox", {
        authorization: "Bearer test-cron-secret-value-staging-only",
      }),
    );
    assert.equal(validOutbox.status, 200);
    assert.equal(validOutbox.headers.get("cache-control"), "private, no-store");
    assert.equal(calls.outbox, 1);

    const validReminders = await remindersRoute.GET(
      makeNextRequest("https://slotwise-staging.vercel.app/api/cron/reminders", {
        authorization: "Bearer test-cron-secret-value-staging-only",
      }),
    );
    assert.equal(validReminders.status, 200);
    assert.equal(calls.reminders, 1);
    assert.equal(calls.holds, 1);
    assert.equal(calls.subs, 1);
  } finally {
    if (savedCronSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = savedCronSecret;
    }
  }
});

test("Reschedule outbox rows render cleanly, stay suppressed with zero Resend calls, and prevent duplicate retries", async () => {
  const prevIsolation = process.env.EMAIL_ISOLATION_MODE;
  const prevAppUrl = process.env.NEXT_PUBLIC_APP_URL;
  const prevVercelUrl = process.env.VERCEL_URL;

  process.env.EMAIL_ISOLATION_MODE = "suppress";
  process.env.NEXT_PUBLIC_APP_URL = "https://slotwise-staging.vercel.app";
  process.env.VERCEL_URL = "slotwise-staging.vercel.app";

  const outboundCalls = [];
  const outboxUpdates = [];
  const deliveryLogs = [];

  const mockAdmin = {
    rpc(name) {
      if (name === "claim_notification_outbox") {
        return Promise.resolve({
          data: [
            {
              id: 901,
              idempotency_key: "booking_rescheduled:apt-1:20270101010000123456",
              recipient_email: "customer@slotwise-test.invalid",
              template_name: "booking_rescheduled",
              attempts: 1,
              max_attempts: 5,
              created_at: "2027-01-01T01:00:00.000Z",
              payload: {
                appointmentId: "apt-1",
                bookingCode: "SW-RESCHED-01",
                businessName: "Audit Clinic",
                serviceName: "Consultation",
                startAt: "2027-01-05T10:00:00.000Z",
                timezone: "Asia/Kolkata",
              },
            },
          ],
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    },
    from(table) {
      if (table === "appointments") {
        return {
          select() { return this; },
          eq() { return this; },
          maybeSingle() {
            return Promise.resolve({
              data: {
                id: "apt-1",
                business_id: "biz-1",
                booking_code: "SW-RESCHED-01",
                checkin_token: "chk_tok_hidden_test",
                service_name_snapshot: "Consultation",
                price_snapshot: 0,
                currency_snapshot: "INR",
                start_at: "2027-01-05T10:00:00.000Z",
                end_at: "2027-01-05T10:30:00.000Z",
                status: "confirmed",
                customer_name: "Test Guest",
                customer_email: "customer@slotwise-test.invalid",
                customer_phone: null,
                cancellation_reason: null,
                notes: null,
              },
              error: null,
            });
          },
        };
      }
      if (table === "businesses") {
        return {
          select() { return this; },
          eq() { return this; },
          maybeSingle() {
            return Promise.resolve({
              data: {
                id: "biz-1",
                name: "Audit Clinic",
                slug: "audit-clinic",
                logo_url: null,
                email: "owner@slotwise-test.invalid",
                phone: null,
                address_line1: null,
                city: null,
                state: null,
                postal_code: null,
                country: null,
                timezone: "Asia/Kolkata",
              },
              error: null,
            });
          },
        };
      }
      if (table === "notification_outbox") {
        return {
          update(patch) {
            outboxUpdates.push(patch);
            return {
              eq() {
                return Promise.resolve({ error: null });
              },
            };
          },
        };
      }
      if (table === "notification_delivery_logs") {
        return {
          insert(row) {
            deliveryLogs.push(row);
            return Promise.resolve({ error: null });
          },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
  };

  try {
    const outbox = loadTsModule("src/lib/notifications/outbox.ts", {
      "@/lib/supabase/admin": {
        createSupabaseAdminClient() {
          return mockAdmin;
        },
      },
    });

    const summary = await outbox.processNotificationOutbox({
      adminClient: mockAdmin,
      transportConfig: {
        fetchImpl: async (...args) => {
          outboundCalls.push(args);
          throw new Error("Outbound fetch must not run in suppress mode");
        },
      },
    });

    assert.equal(summary.claimed, 1);
    assert.equal(summary.sent, 1);
    assert.equal(summary.suppressed, 1);
    assert.equal(summary.failed, 0);
    assert.equal(outboundCalls.length, 0);
    assert.equal(outboxUpdates[0].status, "sent");
    assert.equal(outboxUpdates[0].provider, "resend_isolated");
    assert.equal(deliveryLogs.length, 1);
    assert.equal(deliveryLogs[0].template_name, "booking_rescheduled");
    assert.equal(deliveryLogs[0].provider, "resend_isolated");
    assert.ok(outbox.computeNextRetryIso(1, 5) !== null);
    assert.equal(outbox.computeNextRetryIso(5, 5), null);
  } finally {
    if (prevIsolation === undefined) delete process.env.EMAIL_ISOLATION_MODE;
    else process.env.EMAIL_ISOLATION_MODE = prevIsolation;
    if (prevAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = prevAppUrl;
    if (prevVercelUrl === undefined) delete process.env.VERCEL_URL;
    else process.env.VERCEL_URL = prevVercelUrl;
  }
});
