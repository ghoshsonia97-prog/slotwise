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
