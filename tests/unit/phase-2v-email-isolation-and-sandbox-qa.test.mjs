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

function createOutboxAdminMock(seedRows, options = {}) {
  const outboxRows = seedRows.map((row) => ({ ...row }));
  const updatedOutbox = [];
  const deliveryLogs = [];
  const upsertedKeys = new Set();

  const appointment = options.appointment ?? {
    id: "apt-11111111-1111-4111-8111-111111111111",
    business_id: "biz-11111111-1111-4111-8111-111111111111",
    customer_id: null,
    customer_name: "QA Customer",
    customer_email: options.customerEmail ?? "qa.customer@slotwise.invalid",
    customer_phone: "+919999999999",
    service_name_snapshot: "Consultation",
    booking_code: "SW-QA-01",
    checkin_token: "token_qa_01",
    price_snapshot: 500,
    currency_snapshot: "INR",
    start_at: "2026-12-29T10:00:00Z",
    end_at: "2026-12-29T10:30:00Z",
    status: options.appointmentStatus ?? "confirmed",
    cancellation_reason: options.cancellationReason ?? null,
    notes: null,
  };

  const business = options.business ?? {
    id: "biz-11111111-1111-4111-8111-111111111111",
    owner_id: "usr-owner-1",
    name: "Greenleaf Clinic",
    slug: "greenleaf-clinic",
    logo_url: null,
    email: options.ownerEmail ?? "qa.owner@slotwise.invalid",
    phone: "+918888888888",
    address_line1: "123 MG Road",
    city: "Bengaluru",
    state: "KA",
    postal_code: "560001",
    country: "IN",
    timezone: "Asia/Kolkata",
    notify_owner_new_booking: true,
    notify_owner_pending_request: true,
    notify_owner_cancellation: true,
  };

  return {
    updatedOutbox,
    deliveryLogs,
    upsertedKeys,
    rpc: async (fnName) => {
      if (fnName === "claim_notification_outbox") {
        return { data: outboxRows, error: null };
      }
      return { data: null, error: null };
    },
    from: (table) => {
      if (table === "appointments") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: appointment, error: null }),
              }),
              maybeSingle: async () => ({ data: appointment, error: null }),
            }),
          }),
        };
      }
      if (table === "businesses") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: business, error: null }),
            }),
          }),
        };
      }
      if (table === "profiles") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { email: business.email, email_reminders_enabled: true },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "notification_outbox") {
        return {
          upsert: (values) => ({
            select: async () => {
              if (upsertedKeys.has(values.idempotency_key)) {
                return { data: [], error: null };
              }
              upsertedKeys.add(values.idempotency_key);
              const id = outboxRows.length + 1;
              outboxRows.push({
                id,
                idempotency_key: values.idempotency_key,
                recipient_email: values.recipient_email,
                template_name: values.template_name,
                payload: values.payload,
                status: "pending",
                attempts: 1,
                created_at: new Date().toISOString(),
              });
              return { data: [{ id }], error: null };
            },
          }),
          update: (vals) => ({
            eq: async (_col, id) => {
              updatedOutbox.push({ id, ...vals });
              return { error: null };
            },
          }),
        };
      }
      if (table === "notification_delivery_logs") {
        return {
          insert: async (logRow) => {
            deliveryLogs.push(logRow);
            return { error: null };
          },
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  };
}

const BASE_EMAIL_INPUT = {
  subject: "Slotwise Booking Update",
  html: "<p>Booking update details</p>",
  text: "Booking update details",
  idempotencyKey: "qa-email-key-1",
};

test("Email Isolation Scenarios 1-7: allowlist, redirect, suppress, CC/BCC, malformed, fail-closed, production sender, and Resend unavailability", async () => {
  const resendMod = loadTsModule("src/lib/email/resend.ts");
  const baseIsolation = {
    vercelEnv: "preview",
    nodeEnv: "production",
    appUrl: "https://slotwise-staging.vercel.app",
    supabaseUrl: "https://osnbqmlbvivqtsnwtlla.supabase.co",
    productionSender: "Slotwise Prod <noreply@slotwise.app>",
  };

  // Scenario 1: Allowed QA recipient (exact email and domain pattern)
  const sentRequests = [];
  const okFetch = async (_url, init) => {
    sentRequests.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: "msg_qa_allowed_1" }), { status: 200 });
  };

  const s1Exact = await resendMod.sendEmailWithResend(
    { ...BASE_EMAIL_INPUT, to: "qa-lead@test-inbox.example" },
    {
      apiKey: "re_test_dummy_key",
      fromEmail: "Slotwise Staging <staging@sandbox-mail.example>",
      fetchImpl: okFetch,
      isolation: {
        ...baseIsolation,
        mode: "allowlist",
        qaAllowlist: "qa-lead@test-inbox.example, @qa.slotwise.invalid",
      },
    },
  );
  assert.equal(s1Exact.ok, true);
  assert.equal(s1Exact.isolation?.action, "allowlist_allowed");
  assert.equal(sentRequests.length, 1);
  assert.deepEqual(sentRequests[0].to, ["qa-lead@test-inbox.example"]);

  const s1Domain = await resendMod.sendEmailWithResend(
    { ...BASE_EMAIL_INPUT, to: "tester2@qa.slotwise.invalid" },
    {
      apiKey: "re_test_dummy_key",
      fromEmail: "Slotwise Staging <staging@sandbox-mail.example>",
      fetchImpl: okFetch,
      isolation: {
        ...baseIsolation,
        mode: "allowlist",
        qaAllowlist: "qa-lead@test-inbox.example, @qa.slotwise.invalid",
      },
    },
  );
  assert.equal(s1Domain.ok, true);
  assert.equal(sentRequests.length, 2);

  // Scenario 2: Non-allowed external recipient fails closed with zero HTTP calls
  let externalFetchCalls = 0;
  const neverFetch = async () => {
    externalFetchCalls += 1;
    throw new Error("Resend must not be called");
  };
  const s2Blocked = await resendMod.sendEmailWithResend(
    { ...BASE_EMAIL_INPUT, to: "real.customer@external-mail.example" },
    {
      apiKey: "re_test_dummy_key",
      fromEmail: "Slotwise Staging <staging@sandbox-mail.example>",
      fetchImpl: neverFetch,
      isolation: {
        ...baseIsolation,
        mode: "allowlist",
        qaAllowlist: "qa-lead@test-inbox.example, @qa.slotwise.invalid",
      },
    },
  );
  assert.equal(s2Blocked.ok, false);
  assert.equal(s2Blocked.blockedByIsolation, true);
  assert.equal(s2Blocked.permanent, true);
  assert.equal(s2Blocked.retryable, false);
  assert.equal(s2Blocked.isolation?.action, "blocked_non_allowlisted");
  assert.equal(externalFetchCalls, 0);

  // Scenario 3 & 4: Multiple recipients + CC/BCC enforcement
  const s3MultiAllowed = await resendMod.sendEmailWithResend(
    {
      ...BASE_EMAIL_INPUT,
      to: ["qa1@qa.slotwise.invalid", "qa2@qa.slotwise.invalid"],
      cc: ["cc-qa@qa.slotwise.invalid"],
      bcc: "bcc-qa@qa.slotwise.invalid",
      replyTo: "real.customer@external-mail.example",
    },
    {
      apiKey: "re_test_dummy_key",
      fromEmail: "Slotwise Staging <staging@sandbox-mail.example>",
      fetchImpl: okFetch,
      isolation: {
        ...baseIsolation,
        mode: "allowlist",
        qaAllowlist: "@qa.slotwise.invalid",
      },
    },
  );
  assert.equal(s3MultiAllowed.ok, true);
  assert.equal(sentRequests.length, 3);
  assert.equal(sentRequests[2].reply_to, undefined); // non-allowlisted reply_to stripped

  const s4CcBlocked = await resendMod.sendEmailWithResend(
    {
      ...BASE_EMAIL_INPUT,
      to: "qa1@qa.slotwise.invalid",
      cc: ["external.user@external-mail.example"],
    },
    {
      apiKey: "re_test_dummy_key",
      fromEmail: "Slotwise Staging <staging@sandbox-mail.example>",
      fetchImpl: neverFetch,
      isolation: {
        ...baseIsolation,
        mode: "allowlist",
        qaAllowlist: "@qa.slotwise.invalid",
      },
    },
  );
  assert.equal(s4CcBlocked.ok, false);
  assert.equal(s4CcBlocked.blockedByIsolation, true);
  assert.equal(externalFetchCalls, 0);

  const s4BccBlocked = await resendMod.sendEmailWithResend(
    {
      ...BASE_EMAIL_INPUT,
      to: "qa1@qa.slotwise.invalid",
      bcc: "sneaky@external-mail.example",
    },
    {
      apiKey: "re_test_dummy_key",
      fromEmail: "Slotwise Staging <staging@sandbox-mail.example>",
      fetchImpl: neverFetch,
      isolation: {
        ...baseIsolation,
        mode: "allowlist",
        qaAllowlist: "@qa.slotwise.invalid",
      },
    },
  );
  assert.equal(s4BccBlocked.ok, false);
  assert.equal(s4BccBlocked.blockedByIsolation, true);
  assert.equal(externalFetchCalls, 0);

  // Redirect mode rewrites recipient exclusively to EMAIL_QA_REDIRECT_TO and strips CC/BCC/replyTo
  const s4Redirect = await resendMod.sendEmailWithResend(
    {
      ...BASE_EMAIL_INPUT,
      to: "real.customer@external-mail.example",
      cc: ["external.cc@external-mail.example"],
      bcc: ["external.bcc@external-mail.example"],
      replyTo: "owner@example.com",
    },
    {
      apiKey: "re_test_dummy_key",
      fromEmail: "Slotwise Staging <staging@sandbox-mail.example>",
      fetchImpl: okFetch,
      isolation: {
        ...baseIsolation,
        mode: "redirect",
        qaRedirectTo: "qa-sink@slotwise.invalid",
      },
    },
  );
  assert.equal(s4Redirect.ok, true);
  assert.equal(s4Redirect.isolation?.action, "redirected");
  assert.equal(s4Redirect.isolation?.redirectedTo, "qa-sink@slotwise.invalid");
  assert.deepEqual(sentRequests[3].to, ["qa-sink@slotwise.invalid"]);
  assert.equal(sentRequests[3].cc, undefined);
  assert.equal(sentRequests[3].bcc, undefined);
  assert.equal(sentRequests[3].reply_to, undefined);
  assert.match(sentRequests[3].subject, /^\[QA REDIRECT\]/);

  // Scenario 5: Malformed / CRLF injected addresses fail closed permanently
  for (const badInput of [
    { ...BASE_EMAIL_INPUT, to: "not-an-email" },
    { ...BASE_EMAIL_INPUT, to: "qa@slotwise.invalid\r\nBcc: evil@attacker.com" },
    { ...BASE_EMAIL_INPUT, to: [] },
    { ...BASE_EMAIL_INPUT, to: "qa@slotwise.invalid", cc: ["bad-cc"] },
    { ...BASE_EMAIL_INPUT, to: "qa@slotwise.invalid", bcc: ["bad-bcc"] },
  ]) {
    const res = await resendMod.sendEmailWithResend(badInput, {
      apiKey: "re_test_dummy_key",
      fromEmail: "Slotwise Staging <staging@sandbox-mail.example>",
      fetchImpl: neverFetch,
      isolation: { ...baseIsolation, mode: "suppress" },
    });
    assert.equal(res.ok, false);
    assert.equal(res.permanent, true);
    assert.equal(externalFetchCalls, 0);
  }

  // Scenario 6: Missing / invalid / "off" isolation config + production-sender safeguard in staging
  const misconfiguredCases = [
    { ...baseIsolation, mode: undefined },
    { ...baseIsolation, mode: "off" },
    { ...baseIsolation, mode: "bogus-mode" },
    { ...baseIsolation, mode: "allowlist", qaAllowlist: "" },
    { ...baseIsolation, mode: "allowlist", qaAllowlist: "invalid-token" },
    { ...baseIsolation, mode: "redirect", qaRedirectTo: "not-valid" },
    { ...baseIsolation, mode: "redirect", qaRedirectTo: "noreply@slotwise.app" },
  ];
  for (const iso of misconfiguredCases) {
    const res = await resendMod.sendEmailWithResend(
      { ...BASE_EMAIL_INPUT, to: "qa@slotwise.invalid" },
      {
        apiKey: "re_test_dummy_key",
        fromEmail: "Slotwise Staging <staging@sandbox-mail.example>",
        fetchImpl: neverFetch,
        isolation: iso,
      },
    );
    assert.equal(res.ok, false);
    assert.equal(res.blockedByIsolation, true);
    assert.equal(res.permanent, true);
    assert.equal(res.isolation?.action, "blocked_misconfigured");
    assert.equal(externalFetchCalls, 0);
  }

  // Production-sender safeguard rejects sending with production fromEmail while isolated
  const prodSenderBlocked = await resendMod.sendEmailWithResend(
    { ...BASE_EMAIL_INPUT, to: "qa@slotwise.invalid" },
    {
      apiKey: "re_test_dummy_key",
      fromEmail: "Slotwise <noreply@slotwise.app>",
      fetchImpl: neverFetch,
      isolation: {
        ...baseIsolation,
        mode: "allowlist",
        qaAllowlist: "qa@slotwise.invalid",
      },
    },
  );
  assert.equal(prodSenderBlocked.ok, false);
  assert.equal(prodSenderBlocked.blockedByIsolation, true);
  assert.equal(externalFetchCalls, 0);

  // Production runtime still sends directly when mode is unset/off and not non-production
  const prodAllowed = await resendMod.sendEmailWithResend(
    { ...BASE_EMAIL_INPUT, to: "customer@external-mail.example" },
    {
      apiKey: "re_prod_dummy",
      fromEmail: "Slotwise <noreply@slotwise.app>",
      fetchImpl: okFetch,
      isolation: {
        nodeEnv: "production",
        vercelEnv: "production",
        appUrl: "https://slotwise.app",
        supabaseUrl: "https://ebxsmlcukmywxjsvjuzi.supabase.co",
      },
    },
  );
  assert.equal(prodAllowed.ok, true);
  assert.equal(prodAllowed.isolation?.environmentClass, "production");
  assert.equal(prodAllowed.isolation?.action, "live_allowed");

  // Scenario 7: Resend unavailable (missing config, 503 outage, and safe suppress mode without Resend)
  const missingCreds = await resendMod.sendEmailWithResend(
    { ...BASE_EMAIL_INPUT, to: "qa@slotwise.invalid" },
    {
      apiKey: "",
      fromEmail: "",
      fetchImpl: neverFetch,
      isolation: {
        ...baseIsolation,
        mode: "allowlist",
        qaAllowlist: "qa@slotwise.invalid",
      },
    },
  );
  assert.equal(missingCreds.ok, false);
  assert.equal(missingCreds.retryable, true);
  assert.equal(externalFetchCalls, 0);

  const unavailableResend = await resendMod.sendEmailWithResend(
    { ...BASE_EMAIL_INPUT, to: "qa@slotwise.invalid" },
    {
      apiKey: "re_test_dummy",
      fromEmail: "staging@sandbox-mail.example",
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: "Service unavailable" }), {
          status: 503,
        }),
      isolation: {
        ...baseIsolation,
        mode: "allowlist",
        qaAllowlist: "qa@slotwise.invalid",
      },
    },
  );
  assert.equal(unavailableResend.ok, false);
  assert.equal(unavailableResend.retryable, true);
  assert.equal(unavailableResend.httpStatus, 503);

  const suppressWithoutResend = await resendMod.sendEmailWithResend(
    { ...BASE_EMAIL_INPUT, to: "external.customer@external-mail.example" },
    {
      apiKey: "",
      fromEmail: "",
      fetchImpl: neverFetch,
      isolation: { ...baseIsolation, mode: "suppress" },
    },
  );
  assert.equal(suppressWithoutResend.ok, true);
  assert.equal(suppressWithoutResend.provider, "resend_isolated");
  assert.equal(suppressWithoutResend.suppressed, true);
  assert.equal(externalFetchCalls, 0);
});

test("Email Isolation Scenarios 8-14: outbox duplicate, retry, payment success/failure, cancellation, refund, and reminder", async () => {
  const fetchCalls = [];
  const captureFetch = async (_url, init) => {
    fetchCalls.push({
      headers: init.headers,
      body: JSON.parse(init.body),
    });
    return new Response(JSON.stringify({ id: `msg_${fetchCalls.length}` }), {
      status: 200,
    });
  };

  // Load outbox using real resend.ts
  const admin = createOutboxAdminMock([], {
    customerEmail: "real.external@external-mail.example",
    ownerEmail: "qa.owner@slotwise.invalid",
  });

  const outboxMod = loadTsModule("src/lib/notifications/outbox.ts", {
    "@/lib/supabase/admin": { createSupabaseAdminClient: () => admin },
  });
  const eventsMod = loadTsModule("src/lib/notifications/booking-events.ts", {
    "@/lib/supabase/admin": { createSupabaseAdminClient: () => admin },
    "@/lib/notifications/outbox": outboxMod,
  });

  // Scenario 8: Duplicate notifications use idempotency key and are deduped
  const firstEnqueue = await outboxMod.enqueueNotificationEvent(
    {
      idempotencyKey: "booking_confirmed:apt-11111111-1111-4111-8111-111111111111",
      recipientEmail: "real.external@external-mail.example",
      templateName: "booking_confirmed",
      payload: {
        appointmentId: "apt-11111111-1111-4111-8111-111111111111",
        businessId: "biz-11111111-1111-4111-8111-111111111111",
      },
    },
    admin,
  );
  const dupEnqueue = await outboxMod.enqueueNotificationEvent(
    {
      idempotencyKey: "booking_confirmed:apt-11111111-1111-4111-8111-111111111111",
      recipientEmail: "real.external@external-mail.example",
      templateName: "booking_confirmed",
      payload: {
        appointmentId: "apt-11111111-1111-4111-8111-111111111111",
        businessId: "biz-11111111-1111-4111-8111-111111111111",
      },
    },
    admin,
  );
  assert.equal(firstEnqueue.duplicate, false);
  assert.equal(dupEnqueue.duplicate, true);

  // Scenarios 10-14 enqueued via booking-events helpers:
  await eventsMod.enqueuePaymentFailureAlert(
    {
      appointmentId: "apt-11111111-1111-4111-8111-111111111111",
      businessId: "biz-11111111-1111-4111-8111-111111111111",
      idempotencyKey: "payment_failed:ord_1",
      reason: "Authentication failed",
    },
    admin,
  );
  await eventsMod.enqueueAppointmentStatusNotifications(
    {
      appointmentId: "apt-11111111-1111-4111-8111-111111111111",
      businessId: "biz-11111111-1111-4111-8111-111111111111",
      previousStatus: "confirmed",
      nextStatus: "cancelled",
      cancellationReason: "Customer cancelled",
    },
    admin,
  );
  await eventsMod.enqueueRefundNotification(
    {
      businessId: "biz-11111111-1111-4111-8111-111111111111",
      appointmentId: "apt-11111111-1111-4111-8111-111111111111",
      providerRefundId: "rfnd_ok_1",
      status: "processed",
      amountSubunits: 50000,
      currency: "INR",
    },
    admin,
  );
  await eventsMod.enqueueRefundNotification(
    {
      businessId: "biz-11111111-1111-4111-8111-111111111111",
      appointmentId: "apt-11111111-1111-4111-8111-111111111111",
      providerRefundId: "rfnd_fail_1",
      status: "failed",
      amountSubunits: 50000,
      currency: "INR",
      reason: "Gateway timeout",
    },
    admin,
  );
  await outboxMod.enqueueNotificationEvent(
    {
      idempotencyKey: "apt_reminder_24h:apt-11111111-1111-4111-8111-111111111111",
      recipientEmail: "real.external@external-mail.example",
      templateName: "appointment_reminder",
      payload: {
        appointmentId: "apt-11111111-1111-4111-8111-111111111111",
        businessId: "biz-11111111-1111-4111-8111-111111111111",
        reminderWindow: "24h",
      },
    },
    admin,
  );

  // Process outbox in allowlist mode: external customer emails are blocked permanently;
  // allowlisted QA owner emails are sent cleanly.
  const allowlistSummary = await outboxMod.processNotificationOutbox({
    limit: 20,
    adminClient: admin,
    transportConfig: {
      apiKey: "re_test_dummy_key",
      fromEmail: "Slotwise Staging <staging@sandbox-mail.example>",
      fetchImpl: captureFetch,
      isolation: {
        mode: "allowlist",
        qaAllowlist: "@slotwise.invalid",
        vercelEnv: "preview",
        nodeEnv: "test",
        productionSender: "noreply@slotwise.app",
      },
    },
  });

  // 7 rows claimed:
  // - booking_confirmed -> real.external@external-mail.example (blocked)
  // - payment_failed -> real.external@external-mail.example (blocked)
  // - booking_cancelled -> real.external@external-mail.example (blocked)
  // - owner_booking_cancelled -> qa.owner@slotwise.invalid (sent)
  // - payment_refund_processed -> real.external@external-mail.example (blocked)
  // - payment_refund_failed -> qa.owner@slotwise.invalid (sent)
  // - appointment_reminder -> real.external@external-mail.example (blocked)
  assert.equal(allowlistSummary.claimed, 7);
  assert.equal(allowlistSummary.sent, 2);
  assert.equal(allowlistSummary.failed, 5);
  assert.equal(allowlistSummary.blocked, 5);
  assert.equal(fetchCalls.length, 2);
  for (const req of fetchCalls) {
    assert.deepEqual(req.body.to, ["qa.owner@slotwise.invalid"]);
    assert.notEqual(req.headers.Authorization, "Bearer ");
  }

  // Scenario 9: Retried notification (attempts = 2) in suppress mode produces zero Resend calls
  const retryAdmin = createOutboxAdminMock([
    {
      id: 99,
      idempotency_key: "payment_failed:retry_2",
      recipient_email: "real.external@external-mail.example",
      template_name: "payment_failed",
      payload: {
        appointmentId: "apt-11111111-1111-4111-8111-111111111111",
        businessId: "biz-11111111-1111-4111-8111-111111111111",
        paymentFailureReason: "Retry check",
      },
      status: "processing",
      attempts: 2,
      created_at: new Date().toISOString(),
    },
  ]);

  const beforeRetryCalls = fetchCalls.length;
  const suppressSummary = await outboxMod.processNotificationOutbox({
    limit: 5,
    adminClient: retryAdmin,
    transportConfig: {
      apiKey: "re_test_dummy_key",
      fromEmail: "Slotwise Staging <staging@sandbox-mail.example>",
      fetchImpl: captureFetch,
      isolation: {
        mode: "suppress",
        vercelEnv: "preview",
        nodeEnv: "test",
        productionSender: "noreply@slotwise.app",
      },
    },
  });
  assert.equal(fetchCalls.length, beforeRetryCalls); // 0 external HTTP calls
  assert.equal(suppressSummary.sent, 1);
  assert.equal(suppressSummary.suppressed, 1);
  assert.equal(retryAdmin.updatedOutbox[0]?.provider, "resend_isolated");
  assert.equal(retryAdmin.deliveryLogs[0]?.provider, "resend_isolated");

  // Also verify redirect mode across all notifications redirects safely to single QA inbox
  const redirectBefore = fetchCalls.length;
  const redirectSummary = await outboxMod.processNotificationOutbox({
    limit: 5,
    adminClient: retryAdmin,
    transportConfig: {
      apiKey: "re_test_dummy_key",
      fromEmail: "Slotwise Staging <staging@sandbox-mail.example>",
      fetchImpl: captureFetch,
      isolation: {
        mode: "redirect",
        qaRedirectTo: "qa-sink@slotwise.invalid",
        vercelEnv: "preview",
        nodeEnv: "test",
        productionSender: "noreply@slotwise.app",
      },
    },
  });
  assert.equal(redirectSummary.sent, 1);
  assert.equal(redirectSummary.results[0]?.redirectedTo, "qa-sink@slotwise.invalid");
  assert.equal(fetchCalls.length, redirectBefore + 1);
  assert.deepEqual(fetchCalls[redirectBefore].body.to, ["qa-sink@slotwise.invalid"]);
});

test("Razorpay Sandbox Mocked Lifecycle QA: OAuth, Checkout, Signature Verify, Webhook Dedupe, Refunds, and Expired Hold Cleanup", async () => {
  const envBackup = { ...process.env };
  try {
    process.env.SUPABASE_SECRET_KEY = "sb_secret_sandbox_unit_test";
    process.env.RAZORPAY_PAYMENTS_ENABLED = "true";
    process.env.RAZORPAY_PARTNER_CLIENT_ID = "rzp_sandbox_client_123";
    process.env.RAZORPAY_PARTNER_CLIENT_SECRET = "rzp_sandbox_secret_1234567890";
    process.env.RAZORPAY_OAUTH_REDIRECT_URI =
      "https://slotwise-staging.vercel.app/api/v1/payments/oauth/callback";
    process.env.RAZORPAY_OAUTH_STATE_SECRET =
      "0123456789abcdef0123456789abcdef";
    process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_sandbox_test_secret";
    process.env.RAZORPAY_TOKEN_ENCRYPTION_KEY = crypto
      .randomBytes(32)
      .toString("base64");

    const cryptoMod = loadTsModule("src/lib/payments/crypto.ts");
    const checkoutSvc = loadTsModule("src/lib/payments/checkout-service.ts");
    const webhookSvc = loadTsModule("src/lib/payments/webhook-service.ts");
    const refundSvc = loadTsModule("src/lib/payments/refund-service.ts");

    // 1. Verify HMAC checkout signature helper
    const sig = crypto
      .createHmac("sha256", process.env.RAZORPAY_PARTNER_CLIENT_SECRET)
      .update("order_sbx_1|pay_sbx_1")
      .digest("hex");
    assert.equal(
      cryptoMod.verifyRazorpayCheckoutSignature(
        "order_sbx_1",
        "pay_sbx_1",
        sig,
        process.env.RAZORPAY_PARTNER_CLIENT_SECRET,
      ),
      true,
    );
    assert.equal(
      cryptoMod.verifyRazorpayCheckoutSignature(
        "order_sbx_1",
        "pay_sbx_1",
        sig.replace(/^./, sig[0] === "a" ? "b" : "a"),
        process.env.RAZORPAY_PARTNER_CLIENT_SECRET,
      ),
      false,
    );

    // 2. Webhook deduplication + signature verification + replay + digest conflict
    const rpcCalls = [];
    const webhookEventsSeen = new Map();
    const adminMock = {
      rpc: async (name, args) => {
        rpcCalls.push({ name, args });
        if (name === "begin_payment_webhook_event") {
          const prev = webhookEventsSeen.get(args.p_event_id);
          if (!prev) {
            webhookEventsSeen.set(args.p_event_id, {
              digest: args.p_payload_sha256,
              status: "processing",
            });
            return { data: [{ should_process: true, reason: "acquired" }], error: null };
          }
          if (prev.digest !== args.p_payload_sha256) {
            return {
              data: null,
              error: { code: "23505", message: "Webhook event digest mismatch" },
            };
          }
          return {
            data: [{ should_process: false, reason: "already_processed" }],
            error: null,
          };
        }
        if (name === "confirm_paid_appointment") {
          return {
            data: [
              {
                outcome: "confirmed",
                appointment_id: "apt-1",
                payment_order_id: "ord-1",
                business_id: "biz-1",
                booking_code: "SW-001",
              },
            ],
            error: null,
          };
        }
        if (name === "complete_payment_webhook_event") {
          return { data: true, error: null };
        }
        if (name === "expire_unpaid_appointments") {
          return { data: 3, error: null };
        }
        if (name === "claim_payment_refund") {
          const requested = args.p_refund_amount_subunits ?? 50000;
          if (requested > 50000) {
            return {
              data: [
                {
                  claimed: false,
                  claim_outcome: "exceeds_refundable_balance",
                  payment_account_id: "pa-1",
                  provider_payment_id: "pay_sbx_1",
                  refund_attempt_id: null,
                  intended_amount_subunits: null,
                  currency: "INR",
                  refund_idempotency_key: null,
                  requires_provider_reconciliation: false,
                },
              ],
              error: null,
            };
          }
          return {
            data: [
              {
                claimed: true,
                claim_outcome: "claimed",
                payment_account_id: "pa-1",
                provider_payment_id: "pay_sbx_1",
                refund_attempt_id: "rfnd_attempt_1",
                intended_amount_subunits: requested,
                currency: "INR",
                refund_idempotency_key: "idem_rfnd_1",
                requires_provider_reconciliation: false,
              },
            ],
            error: null,
          };
        }
        if (name === "record_payment_refund_outcome") {
          return {
            data: [
              {
                refund_attempt_id: args.p_refund_attempt_id ?? "rfnd_attempt_1",
                payment_order_id: args.p_payment_order_id ?? "ord-1",
                appointment_id: "apt-1",
                business_id: "biz-1",
                outcome_status: args.p_status,
              },
            ],
            error: null,
          };
        }
        return { data: null, error: null };
      },
      from: (table) => {
        const makeChain = (row) => {
          const chain = {
            eq: () => chain,
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => ({ data: row, error: null }),
          };
          return chain;
        };

        if (table === "business_payment_accounts") {
          const encryptedAccess = cryptoMod.encryptSecretToken(
            "rzp_access_sbx",
            process.env.RAZORPAY_TOKEN_ENCRYPTION_KEY,
            "biz-1",
          );
          const encryptedRefresh = cryptoMod.encryptSecretToken(
            "rzp_refresh_sbx",
            process.env.RAZORPAY_TOKEN_ENCRYPTION_KEY,
            "biz-1",
          );
          return {
            select: () =>
              makeChain({
                id: "pa-1",
                business_id: "biz-1",
                provider: "razorpay_partner",
                connection_status: "connected",
                access_token_encrypted: encryptedAccess,
                refresh_token_encrypted: encryptedRefresh,
                public_token: "pk_sbx_1",
                token_expires_at: new Date(Date.now() + 3600_000).toISOString(),
              }),
          };
        }
        if (table === "payment_orders") {
          return {
            select: () =>
              makeChain({
                id: "ord-1",
                business_id: "biz-1",
                appointment_id: "apt-1",
                payment_account_id: "pa-1",
                provider_order_id: "order_sbx_1",
                provider_payment_id: "pay_sbx_1",
                status: "captured",
                amount_subunits: 50000,
                currency: "INR",
                refunded_subunits: 0,
              }),
          };
        }
        if (table === "audit_logs" || table === "notification_outbox") {
          return {
            insert: async () => ({ error: null }),
            upsert: () => ({ select: async () => ({ data: [{ id: 1 }], error: null }) }),
          };
        }
        return {
          select: () => makeChain(null),
        };
      },
    };

    const webhookPayload = JSON.stringify({
      entity: "event",
      account_id: "acc_sbx_1",
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_sbx_1",
            order_id: "order_sbx_1",
            amount: 50000,
            currency: "INR",
            status: "captured",
            captured: true,
            created_at: 1798440000,
          },
        },
      },
    });
    const webhookSig = crypto
      .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
      .update(webhookPayload)
      .digest("hex");

    const invalidSig = await webhookSvc.processRazorpayWebhook({
      rawBody: webhookPayload,
      signatureHeader: "deadbeef",
      eventIdHeader: "evt_sbx_1",
      adminClient: adminMock,
    });
    assert.equal(invalidSig.httpStatus, 401);

    const firstEvent = await webhookSvc.processRazorpayWebhook({
      rawBody: webhookPayload,
      signatureHeader: webhookSig,
      eventIdHeader: "evt_sbx_1",
      adminClient: adminMock,
    });
    assert.equal(firstEvent.httpStatus, 200);
    assert.equal(firstEvent.outcome, "processed");

    const duplicateEvent = await webhookSvc.processRazorpayWebhook({
      rawBody: webhookPayload,
      signatureHeader: webhookSig,
      eventIdHeader: "evt_sbx_1",
      adminClient: adminMock,
    });
    assert.equal(duplicateEvent.httpStatus, 200);
    assert.equal(duplicateEvent.deduplicated, true);

    const tamperedPayload = webhookPayload.replace("50000", "60000");
    const tamperedSig = crypto
      .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
      .update(tamperedPayload)
      .digest("hex");
    const conflictEvent = await webhookSvc.processRazorpayWebhook({
      rawBody: tamperedPayload,
      signatureHeader: tamperedSig,
      eventIdHeader: "evt_sbx_1",
      adminClient: adminMock,
    });
    assert.equal(conflictEvent.httpStatus, 409);

    // 3. Partial refund succeeds, excess refund rejected
    const partialRefund = await refundSvc.initiateBusinessOrderRefund(
      {
        businessId: "biz-1",
        paymentOrderId: "ord-1",
        actorId: "usr-owner-1",
        amountSubunits: 20000,
        reason: "Partial service adjustment",
      },
      adminMock,
      async () =>
        new Response(
          JSON.stringify({
            id: "rfnd_sbx_partial",
            payment_id: "pay_sbx_1",
            amount: 20000,
            currency: "INR",
            status: "processed",
          }),
          { status: 200 },
        ),
    );
    assert.equal(partialRefund.outcome, "processed");
    assert.equal(partialRefund.providerRefundId, "rfnd_sbx_partial");

    const excessRefund = await refundSvc.initiateBusinessOrderRefund(
      {
        businessId: "biz-1",
        paymentOrderId: "ord-1",
        actorId: "usr-owner-1",
        amountSubunits: 75000,
        reason: "Too much",
      },
      adminMock,
    );
    assert.equal(excessRefund.outcome, "exceeds_refundable_balance");

    // 4. Expired hold cleanup RPC wrapper
    const releasedCount = await checkoutSvc.expireUnpaidAppointmentsSafely(
      adminMock,
      100,
    );
    assert.equal(releasedCount, 3);
  } finally {
    process.env = envBackup;
  }
});

test("Phase 2Q.3 Environment Classification: Production-target staging, ref, missing signals, and contradictory envs fail closed", () => {
  const resendMod = loadTsModule("src/lib/email/resend.ts");
  const baseProd = {
    nodeEnv: "production",
    vercelEnv: "production",
    vercelGitCommitRef: "main",
    vercelProjectId: "prj_prod_other_project",
    appUrl: "https://slotwise.app",
    supabaseUrl: "https://ebxsmlcukmywxjsvjuzi.supabase.co",
  };

  assert.equal(resendMod.detectEnvironmentClass(baseProd), "production");

  // Vercel Production-target deployment of slotwise-staging project (custom domain or standard domain)
  assert.equal(
    resendMod.detectEnvironmentClass({
      ...baseProd,
      vercelProjectId: "prj_mGanuxUq4I43mZ1mt8gzi6XSucCT",
    }),
    "non_production",
  );
  // Missing Supabase URL with staging project identity
  assert.equal(
    resendMod.detectEnvironmentClass({
      ...baseProd,
      vercelProjectId: "prj_mGanuxUq4I43mZ1mt8gzi6XSucCT",
      supabaseUrl: "",
    }),
    "non_production",
  );
  // Non-main branch ref even if VERCEL_ENV=production
  assert.equal(
    resendMod.detectEnvironmentClass({
      ...baseProd,
      vercelGitCommitRef: "staging",
    }),
    "non_production",
  );
  // Contradictory Vercel target vs env
  assert.equal(
    resendMod.detectEnvironmentClass({
      ...baseProd,
      vercelTargetEnv: "preview",
    }),
    "non_production",
  );
  // Missing Supabase URL alone fails closed
  assert.equal(
    resendMod.detectEnvironmentClass({
      ...baseProd,
      supabaseUrl: "",
    }),
    "non_production",
  );
  // Missing Vercel/App signals even with NODE_ENV=production fails closed
  assert.equal(
    resendMod.detectEnvironmentClass({
      nodeEnv: "production",
    }),
    "non_production",
  );
  // Preview deployment
  assert.equal(
    resendMod.detectEnvironmentClass({
      ...baseProd,
      vercelEnv: "preview",
    }),
    "non_production",
  );

  // preflightEmailDelivery permits supabase_default ONLY in positively classified production (mode=off, Resend unconfigured)
  const prodPreflight = resendMod.preflightEmailDelivery(
    { to: "user@external-mail.example" },
    {
      apiKey: "",
      fromEmail: "",
      isolation: { ...baseProd, mode: "off" },
    },
  );
  assert.equal(prodPreflight.allowed, true);
  assert.equal(prodPreflight.deliveryMode, "supabase_default");

  // Production-target staging with missing Resend & missing EMAIL_ISOLATION_MODE NEVER permits supabase_default
  const stagingMissing = resendMod.preflightEmailDelivery(
    { to: "qa@slotwise.invalid" },
    {
      apiKey: "",
      fromEmail: "",
      isolation: {
        nodeEnv: "production",
        vercelEnv: "production",
        vercelProjectId: "prj_mGanuxUq4I43mZ1mt8gzi6XSucCT",
        vercelGitCommitRef: "staging",
        appUrl: "https://slotwise-staging.vercel.app",
        supabaseUrl: "https://osnbqmlbvivqtsnwtlla.supabase.co",
        mode: undefined,
      },
    },
  );
  assert.equal(stagingMissing.allowed, false);
  assert.equal(stagingMissing.httpStatus, 503);

  // Suppress mode succeeds without Resend credentials in staging
  const stagingSuppress = resendMod.preflightEmailDelivery(
    { to: "real@external-mail.example" },
    {
      apiKey: "",
      fromEmail: "",
      isolation: {
        nodeEnv: "production",
        vercelEnv: "production",
        vercelProjectId: "prj_mGanuxUq4I43mZ1mt8gzi6XSucCT",
        vercelGitCommitRef: "staging",
        appUrl: "https://slotwise-staging.vercel.app",
        supabaseUrl: "https://osnbqmlbvivqtsnwtlla.supabase.co",
        mode: "suppress",
      },
    },
  );
  assert.equal(stagingSuppress.allowed, true);
  assert.equal(stagingSuppress.deliveryMode, "suppressed");
});

test("Phase 2Q.3 Auth Email Isolation: Signup, Reset Password, and Verification Resend close Supabase default bypasses", async () => {
  // Static check: browser forms must contain zero direct Supabase Auth email calls
  for (const relPath of [
    "src/components/auth/signup-form.tsx",
    "src/components/auth/reset-password-form.tsx",
    "src/components/auth/login-form.tsx",
    "src/components/account/account-dashboard.tsx",
  ]) {
    const src = fs.readFileSync(path.join(ROOT, relPath), "utf8");
    assert.equal(
      /supabase\.auth\.(signUp|resetPasswordForEmail|resend)\b/.test(src),
      false,
      `${relPath} must not directly call supabase.auth email triggers`,
    );
  }

  const loginSrc = fs.readFileSync(
    path.join(ROOT, "src/components/auth/login-form.tsx"),
    "utf8",
  );
  const dashboardSrc = fs.readFileSync(
    path.join(ROOT, "src/components/account/account-dashboard.tsx"),
    "utf8",
  );
  assert.match(loginSrc, /\/api\/v1\/auth\/resend-verification/);
  assert.match(dashboardSrc, /\/api\/v1\/auth\/resend-verification/);

  const envBackup = { ...process.env };
  try {
    process.env.NEXT_PUBLIC_APP_URL = "https://slotwise-staging.vercel.app";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://osnbqmlbvivqtsnwtlla.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_staging_test";
    process.env.SUPABASE_SECRET_KEY = "sb_secret_staging_test";
    process.env.NODE_ENV = "production";
    process.env.VERCEL_ENV = "production";
    process.env.VERCEL_PROJECT_ID = "prj_mGanuxUq4I43mZ1mt8gzi6XSucCT";
    process.env.VERCEL_GIT_COMMIT_REF = "staging";

    const counters = {
      generateLink: 0,
      serverSignUp: 0,
      serverReset: 0,
      serverResend: 0,
      resendFetch: 0,
      rateLimitMode: "allow",
      sessionUserEmail: null,
      profileRow: {
        id: "usr-unconfirmed-1",
        full_name: "QA Tester",
        email: "qa@slotwise.invalid",
      },
      authUserRow: {
        id: "usr-unconfirmed-1",
        email: "qa@slotwise.invalid",
        email_confirmed_at: null,
      },
    };

    const realResend = loadTsModule("src/lib/email/resend.ts");
    const wrappedResend = {
      ...realResend,
      sendEmailWithResend: async (input, cfg) =>
        realResend.sendEmailWithResend(input, {
          ...cfg,
          fetchImpl: async () => {
            counters.resendFetch += 1;
            return new Response(JSON.stringify({ id: "msg_auth_1" }), {
              status: 200,
            });
          },
        }),
    };

    const adminMock = {
      auth: {
        admin: {
          generateLink: async ({ email }) => {
            counters.generateLink += 1;
            if (email === "nonexistent@slotwise.invalid") {
              return { data: null, error: { message: "User not found" } };
            }
            return {
              data: { properties: { hashed_token: "hashed_tok_test" } },
              error: null,
            };
          },
          getUserById: async () => ({
            data: { user: counters.authUserRow },
            error: null,
          }),
        },
      },
      from: (table) => {
        if (table === "profiles") {
          return {
            select: () => ({
              ilike: (_column, pattern) => ({
                maybeSingle: async () => {
                  const target = String(pattern ?? "").trim().toLowerCase();
                  const row = counters.profileRow;
                  const matches =
                    row && String(row.email ?? "").trim().toLowerCase() === target;
                  return {
                    data: matches ? row : null,
                    error: null,
                  };
                },
              }),
            }),
          };
        }
        return {};
      },
    };

    const serverClientMock = {
      auth: {
        getUser: async () => ({
          data: {
            user: counters.sessionUserEmail
              ? { id: "usr-1", email: counters.sessionUserEmail }
              : null,
          },
          error: null,
        }),
        signUp: async () => {
          counters.serverSignUp += 1;
          return { data: { user: null, session: null }, error: null };
        },
        resetPasswordForEmail: async () => {
          counters.serverReset += 1;
          return { error: null };
        },
        resend: async () => {
          counters.serverResend += 1;
          return { error: null };
        },
      },
    };

    const commonMocks = {
      "@/lib/supabase/admin": { createSupabaseAdminClient: () => adminMock },
      "@/lib/supabase/server": {
        createSupabaseServerClient: async () => serverClientMock,
      },
      "@/lib/auth/rate-limit": {
        resolveRequiredClientIp: () => ({ ipHash: "ip_hash_1" }),
        hashRateLimitValue: (v) => `hash_${v}`,
        enforceRateLimits: async () => {
          if (counters.rateLimitMode === "deny") {
            return {
              allowed: false,
              response: new Response(
                JSON.stringify({
                  error: { code: "RATE_LIMITED", message: "Too many requests" },
                }),
                { status: 429 },
              ),
            };
          }
          return { allowed: true };
        },
      },
      "@/lib/email/resend": wrappedResend,
    };

    const signupRoute = loadTsModule(
      "src/app/api/v1/auth/signup/route.ts",
      commonMocks,
    );
    const resetRoute = loadTsModule(
      "src/app/api/v1/auth/reset-password/route.ts",
      commonMocks,
    );
    const resendRoute = loadTsModule(
      "src/app/api/v1/auth/resend-verification/route.ts",
      commonMocks,
    );

    const makeReq = (body) =>
      new Request("https://slotwise-staging.vercel.app/api/v1/auth/test", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "203.0.113.10",
        },
        body: JSON.stringify(body),
      });

    // Case 1: Missing Resend & missing EMAIL_ISOLATION_MODE -> all three fail closed (503) with ZERO Supabase/Resend calls
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM_EMAIL;
    delete process.env.EMAIL_ISOLATION_MODE;

    const suMissing = await signupRoute.POST(
      makeReq({
        fullName: "Test User",
        email: "qa@slotwise.invalid",
        password: "Password123!",
        confirmPassword: "Password123!",
      }),
    );
    const rpMissing = await resetRoute.POST(
      makeReq({ email: "qa@slotwise.invalid" }),
    );
    const rvMissing = await resendRoute.POST(
      makeReq({ email: "qa@slotwise.invalid" }),
    );
    assert.equal(suMissing.status, 503);
    assert.equal(rpMissing.status, 503);
    assert.equal(rvMissing.status, 503);
    assert.equal(
      counters.generateLink +
        counters.serverSignUp +
        counters.serverReset +
        counters.serverResend +
        counters.resendFetch,
      0,
    );

    // Case 2: EMAIL_ISOLATION_MODE=suppress without Resend creds -> succeeds safely with zero provider calls or link generation
    process.env.EMAIL_ISOLATION_MODE = "suppress";
    const suSuppress = await signupRoute.POST(
      makeReq({
        fullName: "Test User",
        email: "external@external-mail.example",
        password: "Password123!",
        confirmPassword: "Password123!",
      }),
    );
    const suSuppressJson = await suSuppress.json();
    const rpSuppress = await resetRoute.POST(
      makeReq({ email: "external@external-mail.example" }),
    );
    const rvSuppress = await resendRoute.POST(
      makeReq({ email: "external@external-mail.example" }),
    );
    assert.equal(suSuppress.status, 200);
    assert.equal(suSuppressJson.data.suppressed, true);
    assert.equal(rpSuppress.status, 200);
    assert.equal(rvSuppress.status, 200);
    assert.equal(
      counters.generateLink +
        counters.serverSignUp +
        counters.serverReset +
        counters.serverResend +
        counters.resendFetch,
      0,
    );

    // Case 3: allowlist mode with Resend configured blocks non-allowlisted recipients BEFORE generateLink
    process.env.EMAIL_ISOLATION_MODE = "allowlist";
    process.env.EMAIL_QA_ALLOWLIST = "@slotwise.invalid";
    process.env.RESEND_API_KEY = "re_test_dummy_key";
    process.env.RESEND_FROM_EMAIL = "Slotwise Staging <staging@sandbox-mail.example>";

    const suBlocked = await signupRoute.POST(
      makeReq({
        fullName: "External User",
        email: "external@external-mail.example",
        password: "Password123!",
        confirmPassword: "Password123!",
      }),
    );
    const rpBlocked = await resetRoute.POST(
      makeReq({ email: "external@external-mail.example" }),
    );
    const rvBlocked = await resendRoute.POST(
      makeReq({ email: "external@external-mail.example" }),
    );
    assert.equal(suBlocked.status, 403);
    assert.equal(rpBlocked.status, 403);
    assert.equal(rvBlocked.status, 403);
    assert.equal(counters.generateLink, 0);
    assert.equal(counters.resendFetch, 0);

    // Case 4: allowlist permits eligible @slotwise.invalid addresses via isolated Resend path
    const suOk = await signupRoute.POST(
      makeReq({
        fullName: "QA User",
        email: "qa@slotwise.invalid",
        password: "Password123!",
        confirmPassword: "Password123!",
      }),
    );
    assert.equal(suOk.status, 200);
    assert.equal(counters.generateLink, 1);
    assert.equal(counters.resendFetch, 1);

    // Password reset keeps generic anti-enumeration 200 for nonexistent allowlisted user
    const rpNonExistent = await resetRoute.POST(
      makeReq({ email: "nonexistent@slotwise.invalid" }),
    );
    assert.equal(rpNonExistent.status, 200);
    const rpExistent = await resetRoute.POST(
      makeReq({ email: "qa@slotwise.invalid" }),
    );
    assert.equal(rpExistent.status, 200);
    assert.equal(counters.resendFetch, 2);

    // Verification resend delivers for unconfirmed user, skips generateLink for already-confirmed user with identical 200
    const rvOk = await resendRoute.POST(
      makeReq({ email: "qa@slotwise.invalid" }),
    );
    assert.equal(rvOk.status, 200);
    assert.equal(counters.resendFetch, 3);

    counters.authUserRow = {
      id: "usr-confirmed-1",
      email: "qa@slotwise.invalid",
      email_confirmed_at: "2026-12-28T00:00:00Z",
    };
    const rvConfirmed = await resendRoute.POST(
      makeReq({ email: "qa@slotwise.invalid" }),
    );
    assert.equal(rvConfirmed.status, 200);
    assert.equal(counters.resendFetch, 3);

    // Authenticated session email mismatch is rejected 403
    counters.sessionUserEmail = "other-qa@slotwise.invalid";
    const rvMismatch = await resendRoute.POST(
      makeReq({ email: "qa@slotwise.invalid" }),
    );
    assert.equal(rvMismatch.status, 403);
    counters.sessionUserEmail = null;

    // Rate limit enforcement
    counters.rateLimitMode = "deny";
    const rvRateLimited = await resendRoute.POST(
      makeReq({ email: "qa@slotwise.invalid" }),
    );
    assert.equal(rvRateLimited.status, 429);
  } finally {
    process.env = envBackup;
  }
});

function createPhase2Q4AAuthHarness(initialState = {}) {
  const realResend = loadTsModule("src/lib/email/resend.ts", {});
  const realRateLimit = loadTsModule("src/lib/auth/rate-limit.ts", {
    "@/lib/supabase/admin": { createSupabaseAdminClient: () => ({}) },
  });

  const state = {
    generateLinkCalls: 0,
    serverSignUpCalls: 0,
    serverResetCalls: 0,
    serverResendCalls: 0,
    resendFetchCalls: 0,
    capturedResendRequests: [],
    resendHttpStatus: 200,
    resendErrorPayload: { message: "Resend upstream error" },
    rateLimitAllow: true,
    sessionUserEmail: null,
    capturedIlikePatterns: [],
    profiles: [
      {
        id: "usr-unconfirmed-1",
        full_name: "Unconfirmed QA",
        email: "qa@slotwise.invalid",
      },
      {
        id: "usr-confirmed-1",
        full_name: "Confirmed QA",
        email: "confirmed@slotwise.invalid",
      },
      {
        id: "usr-orphan-1",
        full_name: "Orphan QA",
        email: "orphan@slotwise.invalid",
      },
    ],
    authUsersById: {
      "usr-unconfirmed-1": {
        id: "usr-unconfirmed-1",
        email: "qa@slotwise.invalid",
        email_confirmed_at: null,
      },
      "usr-confirmed-1": {
        id: "usr-confirmed-1",
        email: "confirmed@slotwise.invalid",
        email_confirmed_at: "2026-12-20T00:00:00.000Z",
      },
      // usr-orphan-1 intentionally missing
    },
    ...initialState,
  };

  const fetchImpl = async (url, init) => {
    state.resendFetchCalls += 1;
    const rawBody = typeof init?.body === "string" ? init.body : "{}";
    let parsedBody = {};
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      parsedBody = {};
    }
    state.capturedResendRequests.push({
      url: String(url),
      method: init?.method ?? "GET",
      body: parsedBody,
    });

    if (state.resendHttpStatus >= 200 && state.resendHttpStatus < 300) {
      return new Response(
        JSON.stringify({ id: `re_qa_${state.resendFetchCalls}` }),
        { status: state.resendHttpStatus, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify(state.resendErrorPayload), {
      status: state.resendHttpStatus,
      headers: { "Content-Type": "application/json" },
    });
  };

  const wrappedResend = {
    ...realResend,
    sendEmailWithResend: async (input, config = {}) =>
      realResend.sendEmailWithResend(input, {
        ...config,
        fetchImpl,
      }),
  };

  const adminMock = {
    auth: {
      admin: {
        generateLink: async ({ type, email }) => {
          state.generateLinkCalls += 1;
          return {
            data: {
              properties: {
                action_link: `https://osnbqmlbvivqtsnwtlla.supabase.co/auth/v1/verify?token=tok_${state.generateLinkCalls}&type=${type}`,
                hashed_token: `hash_${state.generateLinkCalls}`,
              },
              user: { id: "usr-generated-1", email },
            },
            error: null,
          };
        },
        getUserById: async (userId) => ({
          data: {
            user: Object.prototype.hasOwnProperty.call(state.authUsersById, userId)
              ? state.authUsersById[userId]
              : null,
          },
          error: null,
        }),
      },
    },
    from: (table) => {
      if (table !== "profiles") {
        return {};
      }
      return {
        select: () => ({
          ilike: (column, pattern) => ({
            maybeSingle: async () => {
              const rawPattern = String(pattern ?? "");
              state.capturedIlikePatterns.push(rawPattern);
              const matches = state.profiles.filter((row) =>
                matchesPostgresIlike(String(row[column] ?? ""), rawPattern),
              );
              if (matches.length > 1) {
                return {
                  data: null,
                  error: {
                    code: "PGRST116",
                    message: "JSON object requested, multiple (or no) rows returned",
                  },
                };
              }
              return { data: matches[0] ?? null, error: null };
            },
          }),
        }),
      };
    },
  };

  const serverMock = {
    auth: {
      getUser: async () => ({
        data: {
          user: state.sessionUserEmail
            ? { id: "usr-session-1", email: state.sessionUserEmail }
            : null,
        },
        error: null,
      }),
      signUp: async () => {
        state.serverSignUpCalls += 1;
        return { data: { user: { id: "usr-default-1" } }, error: null };
      },
      resetPasswordForEmail: async () => {
        state.serverResetCalls += 1;
        return { data: {}, error: null };
      },
      resend: async () => {
        state.serverResendCalls += 1;
        return { data: {}, error: null };
      },
    },
  };

  const mocks = {
    "@/lib/supabase/admin": { createSupabaseAdminClient: () => adminMock },
    "@/lib/supabase/server": {
      createSupabaseServerClient: async () => serverMock,
    },
    "@/lib/email/resend": wrappedResend,
    "@/lib/auth/rate-limit": {
      ...realRateLimit,
      resolveRequiredClientIp: () => ({ ip: "203.0.113.10", ipHash: "ip_hash_qa" }),
      enforceRateLimits: async () => {
        if (!state.rateLimitAllow) {
          return {
            allowed: false,
            retryAfterSeconds: 60,
            response: new Response(JSON.stringify({ error: "Too many requests" }), {
              status: 429,
              headers: { "Content-Type": "application/json" },
            }),
          };
        }
        return { allowed: true, retryAfterSeconds: 0 };
      },
    },
  };

  const signupRoute = loadTsModule("src/app/api/v1/auth/signup/route.ts", mocks);
  const resetRoute = loadTsModule("src/app/api/v1/auth/reset-password/route.ts", mocks);
  const resendRoute = loadTsModule(
    "src/app/api/v1/auth/resend-verification/route.ts",
    mocks,
  );

  const makeReq = (body) =>
    new Request("https://slotwise-staging.vercel.app/api/v1/auth", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": "203.0.113.10",
      },
      body: JSON.stringify(body),
    });

  return { state, realResend, signupRoute, resetRoute, resendRoute, makeReq };
}

function applyGenuineProdEnv(overrides = {}) {
  const baseProd = {
    NODE_ENV: "production",
    VERCEL_ENV: "production",
    VERCEL_TARGET_ENV: "production",
    VERCEL_GIT_COMMIT_REF: "main",
    VERCEL_URL: "slotwise.app",
    VERCEL_PROJECT_PRODUCTION_URL: "slotwise.app",
    VERCEL_PROJECT_ID: "prj_prod_real_slotwise",
    SLOTWISE_ENV: "production",
    NEXT_PUBLIC_APP_URL: "https://slotwise.app",
    NEXT_PUBLIC_SUPABASE_URL: "https://ebxsmlcukmywxjsvjuzi.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_prod_mock_only",
    EMAIL_ISOLATION_MODE: "off",
    EMAIL_QA_ALLOWLIST: "",
    EMAIL_QA_REDIRECT_TO: "",
    RESEND_API_KEY: "",
    RESEND_FROM_EMAIL: "",
    RESEND_FROM_NAME: "",
    ...overrides,
  };
  for (const [k, v] of Object.entries(baseProd)) {
    process.env[k] = v;
  }
}

test("Phase 2Q.4A (Section 3.D & 5): URL hostname parsing, contradictory signals, and lookalike domain hardening", () => {
  const realResend = loadTsModule("src/lib/email/resend.ts", {});
  const prodBase = {
    mode: "off",
    qaRedirectTo: null,
    vercelEnv: "production",
    vercelTargetEnv: "production",
    vercelGitCommitRef: "main",
    vercelUrl: "slotwise.app",
    vercelProjectProductionUrl: "slotwise.app",
    vercelProjectId: "prj_prod_real_slotwise",
    slotwiseEnv: "production",
    nodeEnv: "production",
    appUrl: "https://slotwise.app",
    supabaseUrl: "https://ebxsmlcukmywxjsvjuzi.supabase.co",
  };

  assert.equal(realResend.detectEnvironmentClass(prodBase), "production");
  assert.equal(
    realResend.preflightEmailDelivery(
      { to: "real@example.com" },
      { isolation: prodBase },
    ).allowed,
    true,
  );

  // VERCEL_URL and VERCEL_PROJECT_PRODUCTION_URL staging hostnames always force non_production
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      vercelUrl: "slotwise-staging-abc123.vercel.app",
    }),
    "non_production",
  );
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      vercelProjectProductionUrl: "slotwise-staging.vercel.app",
    }),
    "non_production",
  );
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      vercelUrl: "preview.slotwise-staging.vercel.app",
    }),
    "non_production",
  );

  // Custom domain paired with staging VERCEL_PROJECT_ID fails closed to non_production
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      appUrl: "https://book.custom-clinic.example",
      vercelUrl: "book.custom-clinic.example",
      vercelProjectProductionUrl: "book.custom-clinic.example",
      vercelProjectId: "prj_mGanuxUq4I43mZ1mt8gzi6XSucCT",
    }),
    "non_production",
  );
  // Same custom domain with verified production signals remains production
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      appUrl: "https://book.custom-clinic.example",
      vercelUrl: "book.custom-clinic.example",
      vercelProjectProductionUrl: "book.custom-clinic.example",
    }),
    "production",
  );

  // Contradictory single signals fail closed
  for (const contradictory of [
    { vercelEnv: "preview" },
    { vercelTargetEnv: "preview" },
    { vercelGitCommitRef: "staging" },
    { slotwiseEnv: "staging" },
    { nodeEnv: "development" },
    { supabaseUrl: "https://osnbqmlbvivqtsnwtlla.supabase.co" },
    { supabaseUrl: "" },
    { appUrl: "http://localhost:3000" },
    { vercelUrl: "127.0.0.1:3000" },
  ]) {
    assert.equal(
      realResend.detectEnvironmentClass({ ...prodBase, ...contradictory }),
      "non_production",
    );
  }

  // Malformed URLs fail closed to non_production
  for (const malformed of [
    { appUrl: "not a valid url :::" },
    { appUrl: "javascript:alert(1)" },
    { vercelUrl: "://bad-host" },
    { vercelProjectProductionUrl: "https://[bad-ipv6" },
  ]) {
    assert.equal(
      realResend.detectEnvironmentClass({ ...prodBase, ...malformed }),
      "non_production",
    );
  }

  // Query string or path containing "slotwise-staging" on a genuine production host is NOT misclassified
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      appUrl: "https://slotwise.app/dashboard?next=slotwise-staging",
    }),
    "production",
  );
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      appUrl: "https://slotwise.app/slotwise-staging/callback",
    }),
    "production",
  );

  // Malicious lookalike hostname containing "slotwise-staging" inside another domain:
  // 1) Does not falsely spoof staging hostname logic on its own
  // 2) Cannot bypass staging project/branch/Supabase isolation or missing production signals
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      appUrl: "https://not-slotwise-staging.attacker.example",
      vercelProjectId: "prj_mGanuxUq4I43mZ1mt8gzi6XSucCT",
    }),
    "non_production",
  );
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      appUrl: "https://evil-slotwise-staging.example.com",
      vercelEnv: "",
      vercelTargetEnv: "",
      slotwiseEnv: "",
    }),
    "non_production",
  );
  // 3) Even on lookalike host string without staging signals, genuine prod host parser ignores substring spoofing
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      appUrl: "https://evil-slotwise-staging.example.com",
    }),
    "production",
  );
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      appUrl: "https://slotwise-staging.evil.com",
      supabaseUrl: "https://osnbqmlbvivqtsnwtlla.supabase.co",
    }),
    "non_production",
  );
});

test("Phase 2Q.4A (Section 3.A): Production supabase_default routing, contradictory-signal blocking & zero fallback on Resend failure", async () => {
  const envBackup = { ...process.env };
  try {
    // 1. Valid production without Resend credentials uses server-side supabase_default
    const prodHarness = createPhase2Q4AAuthHarness();
    applyGenuineProdEnv();

    const suProd = await prodHarness.signupRoute.POST(
      prodHarness.makeReq({
        email: "new.prod.user@example.com",
        password: "StrongPassword123!",
        confirmPassword: "StrongPassword123!",
        fullName: "Prod User",
      }),
    );
    assert.equal(suProd.status, 200);
    assert.equal((await suProd.json()).data.provider, "supabase_default");

    const rpProd = await prodHarness.resetRoute.POST(
      prodHarness.makeReq({ email: "prod.user@example.com" }),
    );
    assert.equal(rpProd.status, 200);

    const rvProd = await prodHarness.resendRoute.POST(
      prodHarness.makeReq({ email: "prod.user@example.com" }),
    );
    assert.equal(rvProd.status, 200);

    assert.equal(prodHarness.state.serverSignUpCalls, 1);
    assert.equal(prodHarness.state.serverResetCalls, 1);
    assert.equal(prodHarness.state.serverResendCalls, 1);
    assert.equal(prodHarness.state.generateLinkCalls, 0);
    assert.equal(prodHarness.state.resendFetchCalls, 0);

    // 2. Any single contradictory production signal blocks supabase_default with 503
    for (const contradiction of [
      { VERCEL_GIT_COMMIT_REF: "staging" },
      { VERCEL_PROJECT_ID: "prj_mGanuxUq4I43mZ1mt8gzi6XSucCT" },
      { NEXT_PUBLIC_SUPABASE_URL: "" },
      { VERCEL_TARGET_ENV: "preview" },
    ]) {
      const blockedHarness = createPhase2Q4AAuthHarness();
      applyGenuineProdEnv(contradiction);

      const sRes = await blockedHarness.signupRoute.POST(
        blockedHarness.makeReq({
          email: "blocked@example.com",
          password: "StrongPassword123!",
          confirmPassword: "StrongPassword123!",
          fullName: "Blocked User",
        }),
      );
      const rRes = await blockedHarness.resetRoute.POST(
        blockedHarness.makeReq({ email: "blocked@example.com" }),
      );
      const vRes = await blockedHarness.resendRoute.POST(
        blockedHarness.makeReq({ email: "blocked@example.com" }),
      );

      assert.equal(sRes.status, 503);
      assert.equal(rRes.status, 503);
      assert.equal(vRes.status, 503);
      assert.equal(blockedHarness.state.serverSignUpCalls, 0);
      assert.equal(blockedHarness.state.serverResetCalls, 0);
      assert.equal(blockedHarness.state.serverResendCalls, 0);
      assert.equal(blockedHarness.state.generateLinkCalls, 0);
      assert.equal(blockedHarness.state.resendFetchCalls, 0);
    }

    // 3. Failed Resend request under production NEVER falls back to supabase_default
    const failHarness = createPhase2Q4AAuthHarness({ resendHttpStatus: 502 });
    applyGenuineProdEnv({
      RESEND_API_KEY: "re_prod_mock_only",
      RESEND_FROM_EMAIL: "noreply@slotwise.app",
      RESEND_FROM_NAME: "Slotwise",
    });

    const suFail = await failHarness.signupRoute.POST(
      failHarness.makeReq({
        email: "fail.resend@example.com",
        password: "StrongPassword123!",
        confirmPassword: "StrongPassword123!",
        fullName: "Resend Fail",
      }),
    );
    assert.equal(suFail.status, 502);

    const rpFail = await failHarness.resetRoute.POST(
      failHarness.makeReq({ email: "fail.resend@example.com" }),
    );
    assert.equal(rpFail.status, 200);

    const rvFail = await failHarness.resendRoute.POST(
      failHarness.makeReq({ email: "qa@slotwise.invalid" }),
    );
    assert.equal(rvFail.status, 200);

    assert.equal(failHarness.state.resendFetchCalls, 3);
    assert.equal(failHarness.state.serverSignUpCalls, 0);
    assert.equal(failHarness.state.serverResetCalls, 0);
    assert.equal(failHarness.state.serverResendCalls, 0);
  } finally {
    process.env = envBackup;
  }
});

test("Phase 2Q.4A (Section 3.B): EMAIL_ISOLATION_MODE=redirect across all Auth routes and fail-closed QA sink checks", async () => {
  const envBackup = { ...process.env };
  try {
    const h = createPhase2Q4AAuthHarness();
    process.env.NODE_ENV = "production";
    process.env.VERCEL_ENV = "preview";
    process.env.VERCEL_TARGET_ENV = "preview";
    process.env.VERCEL_GIT_COMMIT_REF = "staging";
    process.env.VERCEL_URL = "slotwise-staging.vercel.app";
    process.env.VERCEL_PROJECT_ID = "prj_mGanuxUq4I43mZ1mt8gzi6XSucCT";
    process.env.SLOTWISE_ENV = "staging";
    process.env.NEXT_PUBLIC_APP_URL = "https://slotwise-staging.vercel.app";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://osnbqmlbvivqtsnwtlla.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_staging_mock";
    process.env.EMAIL_ISOLATION_MODE = "redirect";
    process.env.EMAIL_QA_REDIRECT_TO = "qa-sink@slotwise.invalid";
    process.env.RESEND_API_KEY = "re_staging_mock_only";
    process.env.RESEND_FROM_EMAIL = "no-reply@slotwise.invalid";

    const suRedirect = await h.signupRoute.POST(
      h.makeReq({
        email: "real.customer@external-mail.example",
        password: "StrongPassword123!",
        confirmPassword: "StrongPassword123!",
        fullName: "Real Customer",
      }),
    );
    const rpRedirect = await h.resetRoute.POST(
      h.makeReq({ email: "real.customer@external-mail.example" }),
    );
    const rvRedirect = await h.resendRoute.POST(
      h.makeReq({ email: "qa@slotwise.invalid" }),
    );

    assert.equal(suRedirect.status, 200);
    assert.equal(rpRedirect.status, 200);
    assert.equal(rvRedirect.status, 200);
    assert.equal(h.state.capturedResendRequests.length, 3);
    assert.equal(h.state.serverSignUpCalls, 0);
    assert.equal(h.state.serverResetCalls, 0);
    assert.equal(h.state.serverResendCalls, 0);

    for (const req of h.state.capturedResendRequests) {
      assert.deepEqual(req.body.to, ["qa-sink@slotwise.invalid"]);
      assert.equal(req.body.cc, undefined);
      assert.equal(req.body.bcc, undefined);
      assert.equal(req.body.reply_to, undefined);
      assert.match(req.body.subject, /^\[QA REDIRECT\]/);
      assert.match(req.body.html, /QA Redirect Notice/i);
      assert.match(req.body.html, /Original target\(s\):/i);
      assert.equal(req.body.html.includes("real.customer@external-mail.example"), false);
      assert.equal(req.body.html.includes("qa@slotwise.invalid"), false);
    }

    // Missing or invalid EMAIL_QA_REDIRECT_TO fails closed before link generation or fetch
    for (const badSink of ["", "not-an-email"]) {
      const failHarness = createPhase2Q4AAuthHarness();
      process.env.EMAIL_QA_REDIRECT_TO = badSink;

      const sBad = await failHarness.signupRoute.POST(
        failHarness.makeReq({
          email: "real.customer@external-mail.example",
          password: "StrongPassword123!",
          confirmPassword: "StrongPassword123!",
          fullName: "Real Customer",
        }),
      );
      const rBad = await failHarness.resetRoute.POST(
        failHarness.makeReq({ email: "real.customer@external-mail.example" }),
      );
      const vBad = await failHarness.resendRoute.POST(
        failHarness.makeReq({ email: "qa@slotwise.invalid" }),
      );

      assert.equal(sBad.status, 503);
      assert.equal(rBad.status, 503);
      assert.equal(vBad.status, 503);
      assert.equal(failHarness.state.generateLinkCalls, 0);
      assert.equal(failHarness.state.resendFetchCalls, 0);
    }
  } finally {
    process.env = envBackup;
  }
});

test("Phase 2Q.4A (Section 3.C): Filter-aware resend-verification lookup, normalization, confirmed & orphan edge cases", async () => {
  const envBackup = { ...process.env };
  try {
    const h = createPhase2Q4AAuthHarness();
    process.env.NODE_ENV = "production";
    process.env.VERCEL_ENV = "preview";
    process.env.VERCEL_TARGET_ENV = "preview";
    process.env.VERCEL_GIT_COMMIT_REF = "staging";
    process.env.VERCEL_URL = "slotwise-staging.vercel.app";
    process.env.VERCEL_PROJECT_ID = "prj_mGanuxUq4I43mZ1mt8gzi6XSucCT";
    process.env.SLOTWISE_ENV = "staging";
    process.env.NEXT_PUBLIC_APP_URL = "https://slotwise-staging.vercel.app";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://osnbqmlbvivqtsnwtlla.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_staging_mock";
    process.env.EMAIL_ISOLATION_MODE = "allowlist";
    process.env.EMAIL_QA_ALLOWLIST = "@slotwise.invalid";
    process.env.EMAIL_QA_REDIRECT_TO = "";
    process.env.RESEND_API_KEY = "re_staging_mock_only";
    process.env.RESEND_FROM_EMAIL = "no-reply@slotwise.invalid";

    // 1. Unconfirmed user sends magiclink verification
    const rUnconfirmed = await h.resendRoute.POST(
      h.makeReq({ email: "qa@slotwise.invalid" }),
    );
    assert.equal(rUnconfirmed.status, 200);
    assert.equal(h.state.generateLinkCalls, 1);
    assert.equal(h.state.resendFetchCalls, 1);

    // 2. Duplicate mixed-case + whitespace email normalizes and resolves the same unconfirmed user
    const rMixed = await h.resendRoute.POST(
      h.makeReq({ email: "  QA@Slotwise.INVALID  " }),
    );
    assert.equal(rMixed.status, 200);
    assert.equal(h.state.generateLinkCalls, 2);
    assert.equal(h.state.resendFetchCalls, 2);

    // 3. Confirmed user returns generic 200 with zero link generation or delivery
    const rConfirmed = await h.resendRoute.POST(
      h.makeReq({ email: "confirmed@slotwise.invalid" }),
    );
    assert.equal(rConfirmed.status, 200);
    assert.equal(h.state.generateLinkCalls, 2);
    assert.equal(h.state.resendFetchCalls, 2);

    // 4. Nonexistent profile returns generic 200 with zero link generation or delivery
    const rMissing = await h.resendRoute.POST(
      h.makeReq({ email: "nonexistent@slotwise.invalid" }),
    );
    assert.equal(rMissing.status, 200);
    assert.equal(h.state.generateLinkCalls, 2);
    assert.equal(h.state.resendFetchCalls, 2);

    // 5. Orphan profile (no matching auth user) returns generic 200 cleanly
    const rOrphan = await h.resendRoute.POST(
      h.makeReq({ email: "orphan@slotwise.invalid" }),
    );
    assert.equal(rOrphan.status, 200);
    assert.equal(h.state.generateLinkCalls, 2);
    assert.equal(h.state.resendFetchCalls, 2);

    // 6. Malformed email returns 400 validation error
    const rInvalid = await h.resendRoute.POST(
      h.makeReq({ email: "not-a-valid-email" }),
    );
    assert.equal(rInvalid.status, 400);
    assert.equal(h.state.generateLinkCalls, 2);
    assert.equal(h.state.resendFetchCalls, 2);
  } finally {
    process.env = envBackup;
  }
});

test("Phase 2Q.4A (Section 4): Auth & Account suppression UI regression assertions", () => {
  const signupSource = fs.readFileSync(
    path.join(ROOT, "src/components/auth/signup-form.tsx"),
    "utf8",
  );
  const resetSource = fs.readFileSync(
    path.join(ROOT, "src/components/auth/reset-password-form.tsx"),
    "utf8",
  );
  const loginSource = fs.readFileSync(
    path.join(ROOT, "src/components/auth/login-form.tsx"),
    "utf8",
  );
  const accountSource = fs.readFileSync(
    path.join(ROOT, "src/components/account/account-dashboard.tsx"),
    "utf8",
  );

  // Zero browser Supabase Auth email trigger calls remain
  for (const src of [signupSource, resetSource, loginSource, accountSource]) {
    assert.equal(/supabase\.auth\.(signUp|resetPasswordForEmail|resend)\b/.test(src), false);
    assert.match(src, /suppressed/);
  }

  // Distinct non-delivery messaging when email is suppressed
  assert.match(signupSource, /Email delivery is suppressed in this isolated environment/i);
  assert.match(
    signupSource,
    /No\s+confirmation\s+email\s+or\s+account\s+creation\s+request\s+was\s+sent/i,
  );

  // Reset password suppressed copy must NOT leak account existence
  assert.match(
    resetSource,
    /Email delivery is suppressed in this isolated environment\. If an account exists for that email, no reset email was sent\./i,
  );

  // Login and Account verification resend distinguish suppressed delivery
  assert.match(loginSource, /No external email was sent/i);
  assert.match(accountSource, /No external email was sent/i);
});

function matchesPostgresIlike(candidate, pattern) {
  let regexSource = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "\\" && i + 1 < pattern.length) {
      const nextCh = pattern[i + 1];
      regexSource += nextCh.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i += 1;
    } else if (ch === "%") {
      regexSource += ".*";
    } else if (ch === "_") {
      regexSource += ".";
    } else {
      regexSource += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  regexSource += "$";
  return new RegExp(regexSource, "i").test(candidate);
}

test("Phase 2Q.4C (2Q4B-01): Trailing-dot hostname normalization and multiple trailing dot fail-closed handling", () => {
  const realResend = loadTsModule("src/lib/email/resend.ts", {});
  const prodBase = {
    mode: "off",
    qaRedirectTo: null,
    vercelEnv: "production",
    vercelTargetEnv: "production",
    vercelGitCommitRef: "main",
    vercelUrl: "slotwise.app",
    vercelProjectProductionUrl: "slotwise.app",
    vercelProjectId: "prj_prod_real_slotwise",
    slotwiseEnv: "production",
    nodeEnv: "production",
    appUrl: "https://slotwise.app",
    supabaseUrl: "https://ebxsmlcukmywxjsvjuzi.supabase.co",
  };

  // Single trailing dot on staging hostname classifies as non_production
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      appUrl: "https://slotwise-staging.vercel.app.",
    }),
    "non_production",
  );
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      vercelUrl: "preview.slotwise-staging.vercel.app.",
    }),
    "non_production",
  );
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      appUrl: "http://localhost.:3000",
    }),
    "non_production",
  );
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      appUrl: "http://[::1]:3000",
    }),
    "non_production",
  );

  // Valid single trailing dot FQDN on genuine production hostname remains production
  assert.equal(
    realResend.detectEnvironmentClass({
      ...prodBase,
      appUrl: "https://slotwise.app.",
      vercelUrl: "slotwise.app.",
      vercelProjectProductionUrl: "slotwise.app.",
    }),
    "production",
  );

  // Multiple trailing dots fail closed to non_production
  for (const multiDot of [
    { appUrl: "https://slotwise-staging.vercel.app.." },
    { appUrl: "https://slotwise.app.." },
    { vercelUrl: "slotwise.app.." },
    { vercelProjectProductionUrl: "slotwise.app.." },
  ]) {
    assert.equal(
      realResend.detectEnvironmentClass({ ...prodBase, ...multiDot }),
      "non_production",
    );
  }
});

test("Phase 2Q.4C (2Q4B-02 & 2Q4B-03): Escaped SQL ILIKE wildcard protection and harness rate-limit enforcement", async () => {
  const envBackup = { ...process.env };
  try {
    const h = createPhase2Q4AAuthHarness({
      profiles: [
        {
          id: "usr-wildcard-1",
          full_name: "Wildcard Neighbor",
          email: "janexdoe@slotwise.invalid",
        },
        {
          id: "usr-confirmed-1",
          full_name: "Confirmed QA",
          email: "confirmed_user@slotwise.invalid",
        },
        {
          id: "usr-orphan-1",
          full_name: "Orphan QA",
          email: "orphan_user@slotwise.invalid",
        },
      ],
      authUsersById: {
        "usr-wildcard-1": {
          id: "usr-wildcard-1",
          email: "janexdoe@slotwise.invalid",
          email_confirmed_at: null,
        },
        "usr-confirmed-1": {
          id: "usr-confirmed-1",
          email: "confirmed_user@slotwise.invalid",
          email_confirmed_at: "2026-12-20T00:00:00.000Z",
        },
      },
    });

    process.env.NODE_ENV = "production";
    process.env.VERCEL_ENV = "preview";
    process.env.VERCEL_TARGET_ENV = "preview";
    process.env.VERCEL_GIT_COMMIT_REF = "staging";
    process.env.VERCEL_URL = "slotwise-staging.vercel.app";
    process.env.VERCEL_PROJECT_ID = "prj_mGanuxUq4I43mZ1mt8gzi6XSucCT";
    process.env.SLOTWISE_ENV = "staging";
    process.env.NEXT_PUBLIC_APP_URL = "https://slotwise-staging.vercel.app";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://osnbqmlbvivqtsnwtlla.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_staging_mock";
    process.env.EMAIL_ISOLATION_MODE = "allowlist";
    process.env.EMAIL_QA_ALLOWLIST = "@slotwise.invalid";
    process.env.EMAIL_QA_REDIRECT_TO = "";
    process.env.RESEND_API_KEY = "re_staging_mock_only";
    process.env.RESEND_FROM_EMAIL = "no-reply@slotwise.invalid";

    // 1. Requesting jane_doe@slotwise.invalid when ONLY janexdoe@slotwise.invalid exists
    //    must escape '_' and send ZERO emails instead of wildcard-matching janexdoe.
    const rUnderscoreAbsent = await h.resendRoute.POST(
      h.makeReq({ email: "jane_doe@slotwise.invalid" }),
    );
    assert.equal(rUnderscoreAbsent.status, 200);
    assert.equal(h.state.capturedIlikePatterns[0], "jane\\_doe@slotwise.invalid");
    assert.equal(h.state.generateLinkCalls, 0);
    assert.equal(h.state.resendFetchCalls, 0);

    // 2. When literal Jane_Doe profile IS present alongside janexdoe, mixed-case query resolves ONLY Jane_Doe
    h.state.profiles.push({
      id: "usr-underscore-1",
      full_name: "Jane Underscore",
      email: "Jane_Doe@slotwise.invalid",
    });
    h.state.authUsersById["usr-underscore-1"] = {
      id: "usr-underscore-1",
      email: "Jane_Doe@slotwise.invalid",
      email_confirmed_at: null,
    };

    const rUnderscoreMixed = await h.resendRoute.POST(
      h.makeReq({ email: "  JANE_DOE@Slotwise.INVALID " }),
    );
    assert.equal(rUnderscoreMixed.status, 200);
    assert.equal(h.state.generateLinkCalls, 1);
    assert.equal(h.state.resendFetchCalls, 1);
    assert.deepEqual(h.state.capturedResendRequests[0].body.to, [
      "Jane_Doe@slotwise.invalid",
    ]);

    // 3. janexdoe@slotwise.invalid resolves strictly to janexdoe
    const rNeighbor = await h.resendRoute.POST(
      h.makeReq({ email: "janexdoe@slotwise.invalid" }),
    );
    assert.equal(rNeighbor.status, 200);
    assert.equal(h.state.generateLinkCalls, 2);
    assert.equal(h.state.resendFetchCalls, 2);
    assert.deepEqual(h.state.capturedResendRequests[1].body.to, [
      "janexdoe@slotwise.invalid",
    ]);

    // 4. Confirmed, orphan, and nonexistent underscore addresses trigger zero deliveries
    for (const addr of [
      "confirmed_user@slotwise.invalid",
      "orphan_user@slotwise.invalid",
      "missing_user@slotwise.invalid",
    ]) {
      const res = await h.resendRoute.POST(h.makeReq({ email: addr }));
      assert.equal(res.status, 200);
    }
    assert.equal(h.state.generateLinkCalls, 2);
    assert.equal(h.state.resendFetchCalls, 2);

    // 5. '%' and '\\' addresses rejected by validator return 400 before DB/provider execution
    for (const specialAddr of [
      "jane%doe@slotwise.invalid",
      "jane\\doe@slotwise.invalid",
    ]) {
      const res = await h.resendRoute.POST(h.makeReq({ email: specialAddr }));
      assert.equal(res.status, 400);
    }
    assert.equal(h.state.generateLinkCalls, 2);
    assert.equal(h.state.resendFetchCalls, 2);

    // 6. Rate-limit mock in createPhase2Q4AAuthHarness enforces HTTP 429 cleanly (2Q4B-03)
    h.state.rateLimitAllow = false;
    const suLimited = await h.signupRoute.POST(
      h.makeReq({
        fullName: "Rate Limited",
        email: "limited@slotwise.invalid",
        password: "StrongPassword123!",
        confirmPassword: "StrongPassword123!",
      }),
    );
    const rpLimited = await h.resetRoute.POST(
      h.makeReq({ email: "limited@slotwise.invalid" }),
    );
    const rvLimited = await h.resendRoute.POST(
      h.makeReq({ email: "limited@slotwise.invalid" }),
    );
    assert.equal(suLimited.status, 429);
    assert.equal(rpLimited.status, 429);
    assert.equal(rvLimited.status, 429);
    assert.equal(h.state.generateLinkCalls, 2);
    assert.equal(h.state.resendFetchCalls, 2);
  } finally {
    process.env = envBackup;
  }
});

test("Phase 2Q Email Isolation Fix: suppress mode stays safe and non-blocking even when sender env vars are malformed, while active sending modes still fail closed", async () => {
  const envBackup = { ...process.env };
  const resendMod = loadTsModule("src/lib/email/resend.ts");
  try {
    // 1. extractBareEmailAddress parser contract checks
    assert.equal(resendMod.extractBareEmailAddress("noreply@slotwise.app"), "noreply@slotwise.app");
    assert.equal(
      resendMod.extractBareEmailAddress("Slotwise <noreply@slotwise.app>"),
      "noreply@slotwise.app",
    );
    assert.equal(resendMod.extractBareEmailAddress('"noreply@slotwise.app"'), null);
    assert.equal(resendMod.extractBareEmailAddress('"Slotwise <noreply@slotwise.app>"'), null);
    assert.equal(resendMod.extractBareEmailAddress("slotwise.app"), null);
    assert.equal(resendMod.extractBareEmailAddress("noreply@slotwise.app\r\nBcc: x@y.com"), null);

    // 2. Staging suppress mode succeeds across all 3 auth routes with zero outbound calls
    //    even if EMAIL_PRODUCTION_SENDER, RESEND_FROM_EMAIL, or EMAIL_QA_REDIRECT_TO is malformed.
    process.env.NODE_ENV = "production";
    process.env.VERCEL_ENV = "production";
    process.env.VERCEL_TARGET_ENV = "production";
    process.env.VERCEL_GIT_COMMIT_REF = "staging";
    process.env.VERCEL_URL = "slotwise-staging.vercel.app";
    process.env.VERCEL_PROJECT_ID = "prj_mGanuxUq4I43mZ1mt8gzi6XSucCT";
    process.env.NEXT_PUBLIC_APP_URL = "https://slotwise-staging.vercel.app";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://osnbqmlbvivqtsnwtlla.supabase.co";
    process.env.EMAIL_ISOLATION_MODE = "suppress";
    process.env.RESEND_API_KEY = "re_staging_dummy";
    process.env.EMAIL_PRODUCTION_SENDER = '"noreply@slotwise.app"';
    process.env.RESEND_FROM_EMAIL = "malformed-sender";
    process.env.EMAIL_QA_REDIRECT_TO = "QA Sink <qa@slotwise.invalid>";

    const h = createPhase2Q4AAuthHarness();
    const suRes = await h.signupRoute.POST(
      h.makeReq({
        fullName: "Suppressed Signup",
        email: "suppressed.user@slotwise.invalid",
        password: "StrongPassword123!",
        confirmPassword: "StrongPassword123!",
      }),
    );
    const rpRes = await h.resetRoute.POST(
      h.makeReq({ email: "suppressed.user@slotwise.invalid" }),
    );
    const rvRes = await h.resendRoute.POST(
      h.makeReq({ email: "suppressed.user@slotwise.invalid" }),
    );

    assert.equal(suRes.status, 200);
    assert.equal(rpRes.status, 200);
    assert.equal(rvRes.status, 200);
    assert.equal((await suRes.json()).data.suppressed, true);
    assert.equal((await rpRes.json()).data.suppressed, true);
    assert.equal((await rvRes.json()).data.suppressed, true);
    assert.equal(h.state.generateLinkCalls, 0);
    assert.equal(h.state.serverSignUpCalls, 0);
    assert.equal(h.state.serverResetCalls, 0);
    assert.equal(h.state.serverResendCalls, 0);
    assert.equal(h.state.resendFetchCalls, 0);

    // 3. Active sending isolation modes (redirect / allowlist) STILL fail closed (503)
    //    when EMAIL_PRODUCTION_SENDER is malformed.
    for (const activeCfg of [
      { mode: "redirect", redirectTo: "qa@slotwise.invalid", allowlist: "" },
      { mode: "allowlist", redirectTo: "", allowlist: "qa@slotwise.invalid" },
    ]) {
      process.env.EMAIL_ISOLATION_MODE = activeCfg.mode;
      process.env.EMAIL_QA_REDIRECT_TO = activeCfg.redirectTo;
      process.env.EMAIL_QA_ALLOWLIST = activeCfg.allowlist;
      process.env.RESEND_FROM_EMAIL = "Slotwise Staging <staging@slotwise.invalid>";
      process.env.EMAIL_PRODUCTION_SENDER = '"noreply@slotwise.app"';

      const activeHarness = createPhase2Q4AAuthHarness();
      const sBlocked = await activeHarness.signupRoute.POST(
        activeHarness.makeReq({
          fullName: "Redirect Blocked",
          email: "qa@slotwise.invalid",
          password: "StrongPassword123!",
          confirmPassword: "StrongPassword123!",
        }),
      );
      const rBlocked = await activeHarness.resetRoute.POST(
        activeHarness.makeReq({ email: "qa@slotwise.invalid" }),
      );
      const vBlocked = await activeHarness.resendRoute.POST(
        activeHarness.makeReq({ email: "qa@slotwise.invalid" }),
      );

      assert.equal(sBlocked.status, 503);
      assert.equal(rBlocked.status, 503);
      assert.equal(vBlocked.status, 503);
      assert.equal(activeHarness.state.generateLinkCalls, 0);
      assert.equal(activeHarness.state.resendFetchCalls, 0);
    }
  } finally {
    process.env = envBackup;
  }
});
