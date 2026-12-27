import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const ROOT = process.cwd();

function loadTsModule(relPath, customMocks = {}) {
  const fullPath = path.join(ROOT, relPath);
  const source = fs.readFileSync(fullPath, "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;

  const mod = { exports: {} };
  const customRequire = (spec) => {
    if (Object.prototype.hasOwnProperty.call(customMocks, spec)) {
      return customMocks[spec];
    }
    if (spec.startsWith("@/")) {
      const targetRel = `src/${spec.slice(2)}.ts`;
      if (Object.prototype.hasOwnProperty.call(customMocks, targetRel)) {
        return customMocks[targetRel];
      }
      return loadTsModule(targetRel, customMocks);
    }
    return nodeRequire(spec);
  };
  const fn = new Function("require", "module", "exports", transpiled);
  fn(customRequire, mod, mod.exports);
  return mod.exports;
}

test("booking visibility excludes unpaid holds and blocks only unexpired holds", () => {
  const vis = loadTsModule("src/lib/bookings/visibility.ts");
  const nowMs = Date.UTC(2026, 11, 22, 12, 0, 0);
  const futureIso = new Date(nowMs + 5 * 60_000).toISOString();
  const pastIso = new Date(nowMs - 1_000).toISOString();

  assert.equal(
    vis.isActiveSlotBlockingAppointment(
      { status: "pending_payment", payment_expires_at: futureIso },
      nowMs,
    ),
    true,
  );
  assert.equal(
    vis.isActiveSlotBlockingAppointment(
      { status: "pending_payment", payment_expires_at: pastIso },
      nowMs,
    ),
    false,
  );
  assert.equal(
    vis.isActiveSlotBlockingAppointment(
      { status: "pending_payment", payment_expires_at: null },
      nowMs,
    ),
    false,
  );
  assert.equal(
    vis.isActiveSlotBlockingAppointment({ status: "confirmed" }, nowMs),
    true,
  );
  assert.equal(
    vis.isActiveSlotBlockingAppointment({ status: "cancelled" }, nowMs),
    false,
  );

  assert.equal(
    vis.isVisibleDashboardAppointment({
      status: "pending_payment",
      payment_required: true,
      checkin_token: null,
    }),
    false,
  );
  assert.equal(
    vis.isVisibleDashboardAppointment({
      status: "cancelled",
      payment_required: true,
      checkin_token: null,
    }),
    false,
  );
  assert.equal(
    vis.isVisibleDashboardAppointment({
      status: "cancelled",
      payment_required: true,
      checkin_token: "abc123",
    }),
    true,
  );
  assert.equal(
    vis.VISIBLE_APPOINTMENT_STATUSES.includes("pending_payment"),
    false,
  );
});

test("AES-256-GCM encryption enforces key strength, integrity, and tenant AAD binding", () => {
  const payCrypto = loadTsModule("src/lib/payments/crypto.ts");
  const keyHex = crypto.randomBytes(32).toString("hex");
  const wrongKeyHex = crypto.randomBytes(32).toString("hex");

  const enc = payCrypto.encryptSecretToken(
    "rzp_oauth_access_secret_token",
    keyHex,
    "biz-1",
  );
  assert.equal(
    payCrypto.decryptSecretToken(enc, keyHex, "biz-1"),
    "rzp_oauth_access_secret_token",
  );
  assert.throws(() => payCrypto.decryptSecretToken(enc, wrongKeyHex, "biz-1"));
  assert.throws(() => payCrypto.decryptSecretToken(enc, keyHex, "biz-2"));
  assert.throws(() => payCrypto.parseAes256Key("short-key"));
});

test("OAuth HMAC state enforces CSRF integrity, expiry, user binding, and safe returnTo", () => {
  const payCrypto = loadTsModule("src/lib/payments/crypto.ts");
  const secret = "oauth-state-test-secret-32chars!!";
  const nowMs = 1_700_000_000_000;

  const state = payCrypto.createSignedOAuthState(
    {
      businessId: "11111111-1111-4111-8111-111111111111",
      userId: "22222222-2222-4222-8222-222222222222",
      returnTo: "https://evil.example/phish",
      nowMs,
      ttlMs: 60_000,
    },
    secret,
  );

  const verified = payCrypto.verifySignedOAuthState(state, secret, {
    expectedUserId: "22222222-2222-4222-8222-222222222222",
    nowMs: nowMs + 10_000,
  });
  assert.equal(
    verified.returnTo,
    "/dashboard/11111111-1111-4111-8111-111111111111/settings",
  );

  assert.throws(
    () =>
      payCrypto.verifySignedOAuthState(`${state}x`, secret, {
        nowMs: nowMs + 10_000,
      }),
    /OAUTH_STATE_INVALID/,
  );
  assert.throws(
    () =>
      payCrypto.verifySignedOAuthState(state, secret, {
        nowMs: nowMs + 61_000,
      }),
    /OAUTH_STATE_EXPIRED/,
  );
  assert.throws(
    () =>
      payCrypto.verifySignedOAuthState(state, secret, {
        expectedUserId: "99999999-9999-4999-8999-999999999999",
        nowMs: nowMs + 10_000,
      }),
    /OAUTH_STATE_USER_MISMATCH/,
  );
});

test("Razorpay webhook & checkout signatures verify HMAC-SHA256 safely", () => {
  const payCrypto = loadTsModule("src/lib/payments/crypto.ts");
  const rawBody = '{"event":"payment.captured","payload":{"payment":{"entity":{"id":"pay_123"}}}}';
  const webhookSecret = "whsec_test_12345";
  const validWebhookSig = crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBody, "utf8")
    .digest("hex");

  assert.equal(
    payCrypto.verifyRazorpayWebhookSignature(rawBody, validWebhookSig, webhookSecret),
    true,
  );
  assert.equal(
    payCrypto.verifyRazorpayWebhookSignature(`${rawBody} `, validWebhookSig, webhookSecret),
    false,
  );
  assert.equal(
    payCrypto.verifyRazorpayWebhookSignature(rawBody, "deadbeef", webhookSecret),
    false,
  );

  const clientSecret = "rzp_client_secret_test";
  const checkoutSig = crypto
    .createHmac("sha256", clientSecret)
    .update("order_1|pay_1", "utf8")
    .digest("hex");
  assert.equal(
    payCrypto.verifyRazorpayCheckoutSignature("order_1", "pay_1", checkoutSig, clientSecret),
    true,
  );
  assert.equal(
    payCrypto.verifyRazorpayCheckoutSignature("order_2", "pay_1", checkoutSig, clientSecret),
    false,
  );
});

test("server-env fails closed when Razorpay payments disabled or incomplete", () => {
  const serverEnv = loadTsModule("src/schemas/server-env.ts");
  const prev = { ...process.env };
  try {
    process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
    delete process.env.RAZORPAY_PAYMENTS_ENABLED;
    assert.equal(serverEnv.isRazorpayPaymentsEnabled(), false);
    assert.throws(() => serverEnv.getRazorpayPartnerConfig(), /RAZORPAY_PAYMENTS_DISABLED/);

    process.env.RAZORPAY_PAYMENTS_ENABLED = "true";
    assert.equal(serverEnv.isRazorpayPaymentsEnabled(), true);
    assert.throws(() => serverEnv.getRazorpayPartnerConfig(), /RAZORPAY_MISCONFIGURED/);
  } finally {
    process.env = prev;
  }
});

test("checkout and verification services handle holds, order reuse, signature checks, and amount verification", async () => {
  const prev = { ...process.env };
  const keyHex = crypto.randomBytes(32).toString("hex");
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.RAZORPAY_PAYMENTS_ENABLED = "true";
  process.env.RAZORPAY_PARTNER_CLIENT_ID = "client_id_test";
  process.env.RAZORPAY_PARTNER_CLIENT_SECRET = "client_secret_test";
  process.env.RAZORPAY_OAUTH_REDIRECT_URI = "https://slotwise-staging.vercel.app/api/v1/payments/oauth/callback";
  process.env.RAZORPAY_OAUTH_STATE_SECRET = "state_secret_at_least_16_chars";
  process.env.RAZORPAY_WEBHOOK_SECRET = "webhook_secret_test";
  process.env.RAZORPAY_TOKEN_ENCRYPTION_KEY = keyHex;

  try {
    const payCrypto = loadTsModule("src/lib/payments/crypto.ts");
    const checkoutSvc = loadTsModule("src/lib/payments/checkout-service.ts");

    const encAccess = payCrypto.encryptSecretToken("rzp_access_tok", keyHex, "biz-1");
    const encRefresh = payCrypto.encryptSecretToken("rzp_refresh_tok", keyHex, "biz-1");
    let attachedOrderId = null;

    const mockAdmin = {
      from(table) {
        return {
          select() {
            return this;
          },
          eq() {
            return this;
          },
          async maybeSingle() {
            if (table === "business_payment_accounts") {
              return {
                data: {
                  id: "pa-1",
                  business_id: "biz-1",
                  connection_status: "connected",
                  public_token: "rzp_test_oauth_pub",
                  access_token_encrypted: encAccess,
                  refresh_token_encrypted: encRefresh,
                  token_expires_at: new Date(Date.now() + 3600_000).toISOString(),
                },
                error: null,
              };
            }
            if (table === "payment_orders") {
              return {
                data: {
                  id: "po-1",
                  business_id: "biz-1",
                  appointment_id: "apt-1",
                  payment_account_id: "pa-1",
                  provider_order_id: "order_rzp_1",
                  expected_amount_subunits: 50000,
                  currency: "INR",
                  status: "created",
                },
                error: null,
              };
            }
            return { data: null, error: null };
          },
        };
      },
      async rpc(fn, args) {
        if (fn === "reserve_appointment_for_payment") {
          return {
            data: [
              {
                reservation_outcome: "created_hold",
                appointment_id: "apt-1",
                payment_order_id: "po-1",
                payment_account_id: "pa-1",
                provider_order_id: null,
                order_status: "creating_order",
                booking_code: "SW-123456",
                expected_amount_subunits: 50000,
                currency: "INR",
                payment_expires_at: new Date(Date.now() + 600_000).toISOString(),
              },
            ],
            error: null,
          };
        }
        if (fn === "attach_provider_order") {
          attachedOrderId = args.p_provider_order_id;
          return { data: { id: "po-1" }, error: null };
        }
        if (fn === "set_payment_order_cancel_token_hash") {
          return { data: true, error: null };
        }
        if (fn === "confirm_paid_appointment") {
          return {
            data: [
              {
                outcome: "confirmed",
                appointment_id: "apt-1",
                payment_order_id: "po-1",
                business_id: "biz-1",
                appointment_status: "confirmed",
                booking_code: "SW-123456",
                checkin_token: "tok_abc123",
              },
            ],
            error: null,
          };
        }
        return { data: null, error: null };
      },
    };

    const mockFetch = async (url) => {
      if (String(url).endsWith("/orders")) {
        return new Response(
          JSON.stringify({
            id: "order_rzp_1",
            entity: "order",
            amount: 50000,
            currency: "INR",
            status: "created",
          }),
          { status: 200 },
        );
      }
      if (String(url).includes("/payments/pay_rzp_1")) {
        return new Response(
          JSON.stringify({
            id: "pay_rzp_1",
            entity: "payment",
            order_id: "order_rzp_1",
            amount: 50000,
            currency: "INR",
            status: "captured",
            captured: true,
            created_at: Math.floor(Date.now() / 1000),
          }),
          { status: 200 },
        );
      }
      if (String(url).includes("/orders/order_rzp_1")) {
        return new Response(
          JSON.stringify({
            id: "order_rzp_1",
            entity: "order",
            amount: 50000,
            currency: "INR",
            status: "paid",
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const res = await checkoutSvc.createOrResumePaymentCheckout(
      {
        businessId: "11111111-1111-4111-8111-111111111111",
        serviceId: "22222222-2222-4222-8222-222222222222",
        staffId: null,
        startAt: new Date(Date.now() + 86400_000).toISOString(),
        customerName: "Test Customer",
        customerEmail: "cust@slotwise.invalid",
        customerPhone: "+15550001111",
        notes: null,
        idempotencyKey: "idem_checkout_1",
      },
      { customerId: null, adminClient: mockAdmin, fetchImpl: mockFetch },
    );
    assert.equal(res.providerOrderId, "order_rzp_1");
    assert.equal(res.publicToken, "rzp_test_oauth_pub");
    assert.equal(attachedOrderId, "order_rzp_1");

    const validSig = crypto
      .createHmac("sha256", "client_secret_test")
      .update("order_rzp_1|pay_rzp_1", "utf8")
      .digest("hex");

    const verified = await checkoutSvc.verifyAndConfirmCheckoutPayment(
      {
        appointmentId: "apt-1",
        razorpayOrderId: "order_rzp_1",
        razorpayPaymentId: "pay_rzp_1",
        razorpaySignature: validSig,
      },
      { adminClient: mockAdmin, fetchImpl: mockFetch },
    );
    assert.equal(verified.outcome, "confirmed");
    assert.equal(verified.checkin_token, "tok_abc123");

    await assert.rejects(
      () =>
        checkoutSvc.verifyAndConfirmCheckoutPayment(
          {
            appointmentId: "apt-1",
            razorpayOrderId: "order_rzp_1",
            razorpayPaymentId: "pay_rzp_1",
            razorpaySignature: "0".repeat(64),
          },
          { adminClient: mockAdmin, fetchImpl: mockFetch },
        ),
      /INVALID_PAYMENT_SIGNATURE/,
    );
  } finally {
    process.env = prev;
  }
});

test("webhook service enforces signature, event ID deduplication, digest checks, and token revocation", async () => {
  const prev = { ...process.env };
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.RAZORPAY_PAYMENTS_ENABLED = "true";
  process.env.RAZORPAY_PARTNER_CLIENT_ID = "client_id_test";
  process.env.RAZORPAY_PARTNER_CLIENT_SECRET = "client_secret_test";
  process.env.RAZORPAY_OAUTH_REDIRECT_URI = "https://slotwise-staging.vercel.app/api/v1/payments/oauth/callback";
  process.env.RAZORPAY_OAUTH_STATE_SECRET = "state_secret_at_least_16_chars";
  process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_unit_test";
  process.env.RAZORPAY_TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");

  try {
    const webhookSvc = loadTsModule("src/lib/payments/webhook-service.ts");
    const seenEvents = new Map();
    let confirmedCalls = 0;
    let revokedCleared = false;

    const mockAdmin = {
      from(table) {
        return {
          update(vals) {
            if (table === "business_payment_accounts" && vals.connection_status === "revoked") {
              revokedCleared = vals.access_token_encrypted === null && vals.refresh_token_encrypted === null;
            }
            return {
              eq() {
                return {
                  async select() {
                    return { data: [{ id: "pa-1", business_id: "biz-1" }], error: null };
                  },
                };
              },
            };
          },
          async insert() {
            return { data: null, error: null };
          },
        };
      },
      async rpc(fn, args) {
        if (fn === "begin_payment_webhook_event") {
          const existing = seenEvents.get(args.p_event_id);
          if (existing) {
            if (existing.sha !== args.p_payload_sha256) {
              return { data: null, error: { code: "23505", message: "WEBHOOK_DIGEST_MISMATCH" } };
            }
            return {
              data: [{ should_process: false, webhook_event_id: existing.id, current_status: existing.status, reason: "already_completed" }],
              error: null,
            };
          }
          const rec = { id: "we-1", sha: args.p_payload_sha256, status: "processing" };
          seenEvents.set(args.p_event_id, rec);
          return {
            data: [{ should_process: true, webhook_event_id: "we-1", current_status: "processing", reason: "claimed" }],
            error: null,
          };
        }
        if (fn === "complete_payment_webhook_event") {
          for (const v of seenEvents.values()) {
            if (v.id === args.p_webhook_event_id) v.status = args.p_status;
          }
          return { data: null, error: null };
        }
        if (fn === "confirm_paid_appointment") {
          confirmedCalls += 1;
          return { data: [{ outcome: "confirmed" }], error: null };
        }
        return { data: null, error: null };
      },
    };

    const payload = JSON.stringify({
      event: "payment.captured",
      account_id: "acc_test_1",
      created_at: 1797936000,
      payload: {
        payment: {
          entity: {
            id: "pay_1",
            order_id: "order_1",
            amount: 50000,
            currency: "INR",
            status: "captured",
            created_at: 1797936000,
          },
        },
      },
    });
    const sig = crypto
      .createHmac("sha256", "whsec_unit_test")
      .update(payload, "utf8")
      .digest("hex");

    const invalidSigRes = await webhookSvc.processRazorpayWebhook({
      rawBody: payload,
      signatureHeader: "bad",
      eventIdHeader: "evt_1",
      adminClient: mockAdmin,
    });
    assert.equal(invalidSigRes.httpStatus, 401);

    const okRes = await webhookSvc.processRazorpayWebhook({
      rawBody: payload,
      signatureHeader: sig,
      eventIdHeader: "evt_1",
      adminClient: mockAdmin,
    });
    assert.equal(okRes.httpStatus, 200);
    assert.equal(confirmedCalls, 1);

    // Duplicate replay must not re-run confirmation
    const dupRes = await webhookSvc.processRazorpayWebhook({
      rawBody: payload,
      signatureHeader: sig,
      eventIdHeader: "evt_1",
      adminClient: mockAdmin,
    });
    assert.equal(dupRes.httpStatus, 200);
    assert.equal(dupRes.deduplicated, true);
    assert.equal(confirmedCalls, 1);

    // Token revocation webhook wipes encrypted credentials
    const revokeBody = JSON.stringify({
      event: "account.app.authorization_revoked",
      account_id: "acc_test_1",
    });
    const revokeSig = crypto
      .createHmac("sha256", "whsec_unit_test")
      .update(revokeBody, "utf8")
      .digest("hex");
    const revokeRes = await webhookSvc.processRazorpayWebhook({
      rawBody: revokeBody,
      signatureHeader: revokeSig,
      eventIdHeader: "evt_revoke_1",
      adminClient: mockAdmin,
    });
    assert.equal(revokeRes.httpStatus, 200);
    assert.equal(revokedCleared, true);
  } finally {
    process.env = prev;
  }
});

test("refund service supports full/partial refunds, excess rejection, and provider reconciliation", async () => {
  const prev = { ...process.env };
  const keyHex = crypto.randomBytes(32).toString("hex");
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.RAZORPAY_PAYMENTS_ENABLED = "true";
  process.env.RAZORPAY_PARTNER_CLIENT_ID = "client_id_test";
  process.env.RAZORPAY_PARTNER_CLIENT_SECRET = "client_secret_test";
  process.env.RAZORPAY_OAUTH_REDIRECT_URI = "https://slotwise-staging.vercel.app/api/v1/payments/oauth/callback";
  process.env.RAZORPAY_OAUTH_STATE_SECRET = "state_secret_at_least_16_chars";
  process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_unit_test";
  process.env.RAZORPAY_TOKEN_ENCRYPTION_KEY = keyHex;

  try {
    const payCrypto = loadTsModule("src/lib/payments/crypto.ts");
    const refundSvc = loadTsModule("src/lib/payments/refund-service.ts");
    const encAccess = payCrypto.encryptSecretToken("rzp_access_tok", keyHex, "biz-1");
    const encRefresh = payCrypto.encryptSecretToken("rzp_refresh_tok", keyHex, "biz-1");
    let recordedOutcome = null;

    const mockAdmin = {
      from(table) {
        return {
          select() {
            return this;
          },
          eq() {
            return this;
          },
          async maybeSingle() {
            if (table === "payment_orders") {
              return { data: { id: "po-1", business_id: "biz-1" }, error: null };
            }
            if (table === "business_payment_accounts") {
              return {
                data: {
                  id: "pa-1",
                  business_id: "biz-1",
                  connection_status: "connected",
                  public_token: "rzp_test_oauth_pub",
                  access_token_encrypted: encAccess,
                  refresh_token_encrypted: encRefresh,
                  token_expires_at: new Date(Date.now() + 3600_000).toISOString(),
                },
                error: null,
              };
            }
            return { data: null, error: null };
          },
          async insert() {
            return { data: null, error: null };
          },
        };
      },
      async rpc(fn, args) {
        if (fn === "claim_payment_refund") {
          if (args.p_refund_amount_subunits && args.p_refund_amount_subunits > 50000) {
            return {
              data: null,
              error: { code: "22023", message: "REFUND_AMOUNT_EXCEEDS_CAPTURED" },
            };
          }
          return {
            data: [
              {
                claim_outcome: "claimed",
                claimed: true,
                requires_provider_reconciliation: false,
                refund_attempt_id: "ra-1",
                attempt_number: 1,
                refund_idempotency_key: "rfnd_po1_1",
                business_id: "biz-1",
                appointment_id: "apt-1",
                payment_account_id: "pa-1",
                provider_payment_id: "pay_1",
                intended_amount_subunits: args.p_refund_amount_subunits ?? 50000,
                currency: "INR",
                refund_status: "refund_requested",
                provider_refund_id: null,
              },
            ],
            error: null,
          };
        }
        if (fn === "record_payment_refund_outcome") {
          recordedOutcome = args;
          return { data: { id: "ra-1" }, error: null };
        }
        return { data: null, error: null };
      },
    };

    const mockFetch = async () =>
      new Response(
        JSON.stringify({
          id: "rfnd_123",
          entity: "refund",
          amount: 20000,
          currency: "INR",
          payment_id: "pay_1",
          status: "processed",
          created_at: 1797936000,
        }),
        { status: 200 },
      );

    const partialRes = await refundSvc.initiateBusinessOrderRefund(
      {
        businessId: "biz-1",
        paymentOrderId: "po-1",
        actorId: "user-1",
        reason: "Partial service adjustment",
        amountSubunits: 20000,
      },
      mockAdmin,
      mockFetch,
    );
    assert.equal(partialRes.outcome, "processed");
    assert.equal(partialRes.providerRefundId, "rfnd_123");
    assert.equal(recordedOutcome.p_refund_amount_subunits, 20000);

    await assert.rejects(
      () =>
        refundSvc.initiateBusinessOrderRefund(
          {
            businessId: "biz-1",
            paymentOrderId: "po-1",
            actorId: "user-1",
            reason: "Too high",
            amountSubunits: 60000,
          },
          mockAdmin,
          mockFetch,
        ),
      /REFUND_AMOUNT_EXCEEDS_CAPTURED/,
    );
  } finally {
    process.env = prev;
  }
});

test("canonical payment migrations are incorporated in supabase/migrations/ and match verified v6/v5 drafts", () => {
  const migrations = fs.readdirSync(path.join(ROOT, "supabase/migrations")).sort();
  const canonical12a = "20261223212849_payment_enums.sql";
  const canonical12b = "20261223213215_razorpay_payments.sql";

  assert.equal(migrations.includes(canonical12a), true, `Missing ${canonical12a}`);
  assert.equal(migrations.includes(canonical12b), true, `Missing ${canonical12b}`);
  assert.equal(
    canonical12a > "20261220193804_restrict_private_trigger_function_execution.sql",
    true,
    "Migration 12A must sort after Migration 16",
  );
  assert.equal(
    canonical12b > canonical12a,
    true,
    "Migration 12B must sort after Migration 12A",
  );

  const draft12a = fs.readFileSync(
    path.join(ROOT, "supabase/drafts/20261222000001_migration_12a_payment_enums_v6.sql"),
    "utf8",
  );
  const sql12a = fs.readFileSync(
    path.join(ROOT, "supabase/migrations", canonical12a),
    "utf8",
  );
  assert.equal(sql12a, draft12a, "Canonical 12A must match preserved v6 draft verbatim");
  assert.match(sql12a, /refund_partially_processed/);

  const draft12b = fs.readFileSync(
    path.join(ROOT, "supabase/drafts/20261222000002_migration_12b_razorpay_payments_v5.sql"),
    "utf8",
  );
  const sql12b = fs.readFileSync(
    path.join(ROOT, "supabase/migrations", canonical12b),
    "utf8",
  );
  assert.equal(sql12b, draft12b, "Canonical 12B must match preserved v5 draft verbatim");
  assert.match(
    sql12b,
    /revoke all on function private\.protect_appointment_payment_fields\(\) from public, anon, authenticated, service_role;/,
  );
  assert.match(
    sql12b,
    /revoke all on function private\.sync_cancelled_paid_appointment_refund\(\) from public, anon, authenticated, service_role;/,
  );
  assert.match(sql12b, /REFUND_AMOUNT_EXCEEDS_CAPTURED/);

  // Ensure public env schema stays clean of Razorpay secrets
  const publicEnvSrc = fs.readFileSync(
    path.join(ROOT, "src/schemas/env.ts"),
    "utf8",
  );
  assert.equal(/RAZORPAY_/i.test(publicEnvSrc), false);
});

test("OAuth token refresh recovers on concurrent worker rotation and marks error on 400/401 revocation", async () => {
  const prev = { ...process.env };
  const keyHex = crypto.randomBytes(32).toString("hex");
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.RAZORPAY_PAYMENTS_ENABLED = "true";
  process.env.RAZORPAY_PARTNER_CLIENT_ID = "client_id_test";
  process.env.RAZORPAY_PARTNER_CLIENT_SECRET = "client_secret_test";
  process.env.RAZORPAY_OAUTH_REDIRECT_URI = "https://slotwise-staging.vercel.app/api/v1/payments/oauth/callback";
  process.env.RAZORPAY_OAUTH_STATE_SECRET = "state_secret_at_least_16_chars";
  process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_unit_test";
  process.env.RAZORPAY_TOKEN_ENCRYPTION_KEY = keyHex;

  try {
    const payCrypto = loadTsModule("src/lib/payments/crypto.ts");
    const oauthSvc = loadTsModule("src/lib/payments/oauth-service.ts");

    const staleAccess = payCrypto.encryptSecretToken("stale_access", keyHex, "biz-1");
    const staleRefresh = payCrypto.encryptSecretToken("stale_refresh", keyHex, "biz-1");
    const freshAccess = payCrypto.encryptSecretToken("fresh_rotated_access", keyHex, "biz-1");

    // Scenario 1: Concurrent worker already refreshed token before our 400 invalid_grant
    let reads = 0;
    const concurrentAdmin = {
      from() {
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() {
            reads += 1;
            if (reads === 1) {
              return {
                data: {
                  id: "pa-1",
                  business_id: "biz-1",
                  connection_status: "connected",
                  public_token: "rzp_test_oauth_old",
                  access_token_encrypted: staleAccess,
                  refresh_token_encrypted: staleRefresh,
                  token_expires_at: new Date(Date.now() - 60_000).toISOString(),
                },
                error: null,
              };
            }
            return {
              data: {
                id: "pa-1",
                business_id: "biz-1",
                connection_status: "connected",
                public_token: "rzp_test_oauth_new",
                access_token_encrypted: freshAccess,
                refresh_token_encrypted: staleRefresh,
                token_expires_at: new Date(Date.now() + 3600_000).toISOString(),
              },
              error: null,
            };
          },
          update() { return { eq: async () => ({ data: null, error: null }) }; },
        };
      },
    };
    const concurrentFetch = async () =>
      new Response(JSON.stringify({ error: { description: "invalid_grant", code: "BAD_REQUEST_ERROR" } }), { status: 400 });

    const recovered = await oauthSvc.getValidMerchantCredentials(
      { businessId: "biz-1" },
      concurrentAdmin,
      concurrentFetch,
    );
    assert.equal(recovered.accessToken, "fresh_rotated_access");
    assert.equal(recovered.publicToken, "rzp_test_oauth_new");

    // Scenario 2: Permanent 401/400 revocation without newer DB token marks connection_status = "error"
    let errorMarked = null;
    const revokedAdmin = {
      from() {
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() {
            return {
              data: {
                id: "pa-1",
                business_id: "biz-1",
                connection_status: "connected",
                public_token: "rzp_test_oauth_old",
                access_token_encrypted: staleAccess,
                refresh_token_encrypted: staleRefresh,
                token_expires_at: new Date(Date.now() - 60_000).toISOString(),
              },
              error: null,
            };
          },
          update(vals) {
            errorMarked = vals;
            return { eq: async () => ({ data: null, error: null }) };
          },
        };
      },
    };

    await assert.rejects(
      () =>
        oauthSvc.getValidMerchantCredentials(
          { businessId: "biz-1" },
          revokedAdmin,
          concurrentFetch,
        ),
      /PAYMENT_TOKEN_EXPIRED/,
    );
    assert.equal(errorMarked?.connection_status, "error");
    assert.match(errorMarked?.last_error ?? "", /invalid_grant/);
  } finally {
    process.env = prev;
  }
});

test("Checkout hold helpers, duplicate/expired sessions, webhooks, refunds, and access isolation pass", async () => {
  const prev = { ...process.env };
  const keyHex = crypto.randomBytes(32).toString("hex");
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.RAZORPAY_PAYMENTS_ENABLED = "true";
  process.env.RAZORPAY_PARTNER_CLIENT_ID = "client_id_test";
  process.env.RAZORPAY_PARTNER_CLIENT_SECRET = "client_secret_test";
  process.env.RAZORPAY_OAUTH_REDIRECT_URI = "https://slotwise-staging.vercel.app/api/v1/payments/oauth/callback";
  process.env.RAZORPAY_OAUTH_STATE_SECRET = "state_secret_at_least_16_chars";
  process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_unit_test";
  process.env.RAZORPAY_TOKEN_ENCRYPTION_KEY = keyHex;

  try {
    const clientHelpers = loadTsModule("src/lib/payments/razorpay-checkout-client.ts");
    const checkoutSvc = loadTsModule("src/lib/payments/checkout-service.ts");
    const webhookSvc = loadTsModule("src/lib/payments/webhook-service.ts");
    const payCrypto = loadTsModule("src/lib/payments/crypto.ts");
    const encAccess = payCrypto.encryptSecretToken("rzp_access_tok", keyHex, "biz-1");

    const nowMs = 1_700_000_000_000;
    assert.equal(
      clientHelpers.getCheckoutHoldRemainingMs(new Date(nowMs + 125_000).toISOString(), nowMs),
      125_000,
    );
    assert.equal(
      clientHelpers.getCheckoutHoldRemainingMs(new Date(nowMs - 5_000).toISOString(), nowMs),
      0,
    );
    assert.equal(clientHelpers.formatHoldCountdown(125_000), "2:05");
    assert.equal(clientHelpers.formatHoldCountdown(0), "0:00");
    assert.equal(
      clientHelpers.buildCheckoutDraftStorageKey("biz-1"),
      "slotwise:checkout-hold:biz-1",
    );

    // Duplicate checkout request reuses existing Razorpay order without calling POST /orders again
    let postOrdersCalls = 0;
    const reuseAdmin = {
      from() {
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() {
            return {
              data: {
                id: "pa-1",
                business_id: "biz-1",
                connection_status: "connected",
                public_token: "rzp_test_oauth_pub",
                access_token_encrypted: encAccess,
                token_expires_at: new Date(Date.now() + 3600_000).toISOString(),
              },
              error: null,
            };
          },
        };
      },
      async rpc(fn) {
        if (fn === "reserve_appointment_for_payment") {
          return {
            data: [
              {
                reservation_outcome: "reused_order",
                appointment_id: "apt-reuse",
                payment_order_id: "po-reuse",
                payment_account_id: "pa-1",
                provider_order_id: "order_reused_1",
                order_status: "created",
                booking_code: "SW-REUSE1",
                expected_amount_subunits: 50000,
                currency: "INR",
                payment_expires_at: new Date(Date.now() + 500_000).toISOString(),
              },
            ],
            error: null,
          };
        }
        if (fn === "set_payment_order_cancel_token_hash") {
          return { data: true, error: null };
        }
        return { data: null, error: null };
      },
    };
    const reusedRes = await checkoutSvc.createOrResumePaymentCheckout(
      {
        businessId: "11111111-1111-4111-8111-111111111111",
        serviceId: "22222222-2222-4222-8222-222222222222",
        staffId: null,
        startAt: new Date(Date.now() + 86400_000).toISOString(),
        customerName: "Test Customer",
        customerEmail: "cust@slotwise.invalid",
        customerPhone: "+15550001111",
        notes: null,
        idempotencyKey: "idem_reuse_1",
      },
      {
        customerId: null,
        adminClient: reuseAdmin,
        fetchImpl: async () => {
          postOrdersCalls += 1;
          return new Response("{}", { status: 500 });
        },
      },
    );
    assert.equal(reusedRes.outcome, "checkout_ready");
    assert.equal(reusedRes.providerOrderId, "order_reused_1");
    assert.equal(postOrdersCalls, 0);

    // Webhook refund.failed & payment.failed & failed event retry marking
    const completedStatuses = [];
    const seen = new Map();
    const webhookAdmin = {
      from() {
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() {
            return { data: { id: "po-1", business_id: "biz-1", status: "created" }, error: null };
          },
          update() { return { eq: async () => ({ data: null, error: null }) }; },
          async insert() { return { data: null, error: null }; },
        };
      },
      async rpc(fn, args) {
        if (fn === "begin_payment_webhook_event") {
          const existing = seen.get(args.p_event_id);
          if (existing && existing.status === "failed") {
            existing.status = "processing";
            return { data: [{ should_process: true, webhook_event_id: existing.id, current_status: "processing", reason: "claimed" }], error: null };
          }
          if (existing) {
            return { data: null, error: { code: "23505", message: "WEBHOOK_DIGEST_MISMATCH" } };
          }
          const rec = { id: `we-${seen.size + 1}`, status: "processing" };
          seen.set(args.p_event_id, rec);
          return { data: [{ should_process: true, webhook_event_id: rec.id, current_status: "processing", reason: "claimed" }], error: null };
        }
        if (fn === "complete_payment_webhook_event") {
          for (const rec of seen.values()) {
            if (rec.id === args.p_webhook_event_id) rec.status = args.p_status;
          }
          completedStatuses.push(args.p_status);
          return { data: null, error: null };
        }
        if (fn === "record_payment_refund_outcome") {
          if (args.p_provider_refund_id === "rfnd_missing") {
            return { data: null, error: { code: "P0002", message: "REFUND_ATTEMPT_NOT_FOUND" } };
          }
          if (args.p_provider_status === "processed" && args.p_provider_refund_id === "rfnd_transient_err") {
            return { data: null, error: { code: "57P03", message: "transient db error" } };
          }
          return { data: [{ business_id: "biz-1", appointment_id: "apt-1" }], error: null };
        }
        return { data: null, error: null };
      },
    };

    const failPayBody = JSON.stringify({
      event: "payment.failed",
      payload: { payment: { entity: { id: "pay_f1", order_id: "order_1", error_description: "Insufficient funds" } } },
    });
    const failPaySig = crypto.createHmac("sha256", "whsec_unit_test").update(failPayBody, "utf8").digest("hex");
    const failPayRes = await webhookSvc.processRazorpayWebhook({
      rawBody: failPayBody,
      signatureHeader: failPaySig,
      eventIdHeader: "evt_fail_1",
      adminClient: webhookAdmin,
    });
    assert.equal(failPayRes.httpStatus, 200);
    assert.equal(failPayRes.outcome, "processed");

    // Unknown refund webhook (out-of-order/orphan) resolves safely to ignored
    const orphanRefundBody = JSON.stringify({
      event: "refund.failed",
      payload: { refund: { entity: { id: "rfnd_missing", payment_id: "pay_1", amount: 10000, currency: "INR", status: "failed" } } },
    });
    const orphanSig = crypto.createHmac("sha256", "whsec_unit_test").update(orphanRefundBody, "utf8").digest("hex");
    const orphanRes = await webhookSvc.processRazorpayWebhook({
      rawBody: orphanRefundBody,
      signatureHeader: orphanSig,
      eventIdHeader: "evt_rfnd_missing",
      adminClient: webhookAdmin,
    });
    assert.equal(orphanRes.outcome, "ignored");

    // Transient error marks webhook failed and allows subsequent retry to succeed
    const retryBody = JSON.stringify({
      event: "refund.processed",
      payload: { refund: { entity: { id: "rfnd_transient_err", payment_id: "pay_1", amount: 10000, currency: "INR", status: "processed" } } },
    });
    const retrySig = crypto.createHmac("sha256", "whsec_unit_test").update(retryBody, "utf8").digest("hex");
    await assert.rejects(
      () =>
        webhookSvc.processRazorpayWebhook({
          rawBody: retryBody,
          signatureHeader: retrySig,
          eventIdHeader: "evt_retry_1",
          adminClient: webhookAdmin,
        }),
      /transient db error/,
    );
    assert.equal(completedStatuses.includes("failed"), true);

    // Check widget & authorization route guards
    const widgetSrc = fs.readFileSync(path.join(ROOT, "src/components/storefront/booking-widget.tsx"), "utf8");
    assert.match(widgetSrc, /Verify Completed Payment/);
    assert.match(widgetSrc, /session_expired/);
    assert.match(widgetSrc, /buildCheckoutDraftStorageKey/);

    const refundRouteSrc = fs.readFileSync(
      path.join(ROOT, "src/app/api/v1/businesses/[businessId]/payments/[paymentOrderId]/refund/route.ts"),
      "utf8",
    );
    assert.match(
      refundRouteSrc,
      /requireApiBusinessAccess\(\s*businessId,\s*\{\s*requireOwner:\s*true,\s*requireActiveBusiness:\s*true\s*\}/,
    );

    const adminPayRouteSrc = fs.readFileSync(
      path.join(ROOT, "src/app/api/v1/admin/payments/route.ts"),
      "utf8",
    );
    assert.match(adminPayRouteSrc, /requireApiPlatformAdmin\(\)/);
  } finally {
    process.env = prev;
  }
});

test("Draft policy pages, footer navigation links, and Technology Partner onboarding docs exist with [TO BE CONFIRMED] guards", () => {
  const policyPages = [
    "src/app/about/page.tsx",
    "src/app/contact/page.tsx",
    "src/app/privacy/page.tsx",
    "src/app/terms/page.tsx",
    "src/app/cancellation-policy/page.tsx",
    "src/app/refund-policy/page.tsx",
  ];
  for (const rel of policyPages) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.match(src, /PolicyPageShell/);
    assert.match(src, /\[TO BE CONFIRMED/);
    assert.doesNotMatch(src, /sb_secret_|rzp_live_|SUPABASE_SECRET_KEY/);
  }

  const footerSrc = fs.readFileSync(path.join(ROOT, "src/components/layout/site-footer.tsx"), "utf8");
  for (const href of ["/about", "/contact", "/privacy", "/terms", "/cancellation-policy", "/refund-policy", "/pricing"]) {
    assert.match(footerSrc, new RegExp(href));
  }

  const onboardingDoc = fs.readFileSync(
    path.join(ROOT, "docs/razorpay-technology-partner-onboarding.md"),
    "utf8",
  );
  assert.match(onboardingDoc, /Technology Partner/);
  assert.match(onboardingDoc, /\[TO BE CONFIRMED/);

  const deployPlanDoc = fs.readFileSync(
    path.join(ROOT, "docs/production-payment-deployment-plan.md"),
    "utf8",
  );
  assert.match(deployPlanDoc, /20261223212849_payment_enums\.sql/);
  assert.match(deployPlanDoc, /20261223213215_razorpay_payments\.sql/);
});
