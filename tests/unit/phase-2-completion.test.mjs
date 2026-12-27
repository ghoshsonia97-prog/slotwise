import assert from "node:assert/strict";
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

test("booking visibility excludes pending_payment and abandoned unpaid holds from dashboard, while retaining active holds in customer view", async () => {
  const vis = loadTsModule("src/lib/bookings/visibility.ts");

  assert.equal(
    vis.EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER,
    "payment_required.eq.false,checkin_token.not.is.null",
  );

  // Dashboard operational view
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
      status: "confirmed",
      payment_required: true,
      checkin_token: "chk_valid_token",
    }),
    true,
  );
  assert.equal(
    vis.isVisibleDashboardAppointment({
      status: "pending",
      payment_required: false,
      checkin_token: null,
    }),
    true,
  );

  // Customer account view
  assert.equal(
    vis.isVisibleCustomerAppointment({
      status: "pending_payment",
      payment_required: true,
      checkin_token: null,
    }),
    true,
  );
  assert.equal(
    vis.isVisibleCustomerAppointment({
      status: "cancelled",
      payment_required: true,
      checkin_token: null,
    }),
    false,
  );
  assert.equal(
    vis.isVisibleCustomerAppointment({
      status: "cancelled",
      payment_required: true,
      checkin_token: "chk_refunded",
    }),
    true,
  );

  // Fallback on SQLSTATE 42703 (pre-12B schema)
  const fallbackList = await vis.runWithPaymentColumnsFallback(
    async () => ({
      data: null,
      error: { code: "42703", message: "column payment_required does not exist" },
    }),
    async () => ({
      data: [{ id: "apt-1", status: "confirmed" }],
      error: null,
    }),
  );
  assert.equal(fallbackList.error, null);
  assert.equal(fallbackList.data?.length, 1);

  // Non-42703 error must NOT trigger fallback
  const hardErr = await vis.runWithPaymentColumnsFallback(
    async () => ({
      data: null,
      error: { code: "57P03", message: "database starting up" },
    }),
    async () => ({
      data: [{ id: "should-not-run" }],
      error: null,
    }),
  );
  assert.equal(hardErr.error?.code, "57P03");

  const fallbackCount = await vis.countWithPaymentFilterFallback(
    async () => ({
      count: null,
      error: { code: "42703", message: "column checkin_token does not exist" },
    }),
    async () => ({ count: 7, error: null }),
  );
  assert.equal(fallbackCount.count, 7);
});

test("dashboard, API, and account surfaces wire booking visibility filters consistently", () => {
  const checkedPaths = [
    "src/app/dashboard/[businessId]/appointments/page.tsx",
    "src/app/dashboard/[businessId]/page.tsx",
    "src/app/api/v1/businesses/[businessId]/appointments/route.ts",
    "src/app/api/v1/businesses/[businessId]/overview/route.ts",
  ];
  for (const rel of checkedPaths) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.match(src, /EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER/);
    assert.match(src, /VISIBLE_APPOINTMENT_STATUSES/);
  }
  const accountSrc = fs.readFileSync(
    path.join(ROOT, "src/app/account/page.tsx"),
    "utf8",
  );
  assert.match(accountSrc, /isVisibleCustomerAppointment/);
});

test("Razorpay checkout client helpers validate service eligibility and hold reusability", () => {
  const client = loadTsModule("src/lib/payments/razorpay-checkout-client.ts");

  assert.equal(
    client.isOnlinePaymentEligibleForService(
      { enabled: false, supportedCurrencies: ["INR"] },
      { price: 500, currency: "INR" },
    ),
    false,
  );
  assert.equal(
    client.isOnlinePaymentEligibleForService(
      { enabled: true, supportedCurrencies: ["INR"] },
      { price: 0, currency: "INR" },
    ),
    false,
  );
  assert.equal(
    client.isOnlinePaymentEligibleForService(
      { enabled: true, supportedCurrencies: ["INR"] },
      { price: 500, currency: "USD" },
    ),
    false,
  );
  assert.equal(
    client.isOnlinePaymentEligibleForService(
      { enabled: true, supportedCurrencies: ["INR"] },
      { price: 500, currency: "inr" },
    ),
    true,
  );

  const nowMs = Date.UTC(2026, 11, 24, 12, 0, 0);
  assert.equal(
    client.isPaymentHoldReusable(
      {
        providerOrderId: "order_123",
        publicToken: "rzp_test_pub",
        paymentExpiresAt: new Date(nowMs + 60_000).toISOString(),
      },
      nowMs,
    ),
    true,
  );
  // Less than 15s remaining should NOT reuse stale hold
  assert.equal(
    client.isPaymentHoldReusable(
      {
        providerOrderId: "order_123",
        publicToken: "rzp_test_pub",
        paymentExpiresAt: new Date(nowMs + 10_000).toISOString(),
      },
      nowMs,
    ),
    false,
  );
  assert.equal(
    client.isPaymentHoldReusable(
      {
        providerOrderId: null,
        publicToken: "rzp_test_pub",
        paymentExpiresAt: new Date(nowMs + 60_000).toISOString(),
      },
      nowMs,
    ),
    false,
  );
});

test("multi-staff invite and team schemas enforce validation and disallow post-accept role escalation", () => {
  const team = loadTsModule("src/schemas/team.ts");

  const validInvite = team.createStaffInviteSchema.safeParse({
    email: "staff@example.com",
    role: "staff",
  });
  assert.equal(validInvite.success, true);

  const badInvite = team.createStaffInviteSchema.safeParse({
    email: "not-an-email",
    role: "admin",
  });
  assert.equal(badInvite.success, false);

  // updateTeamMemberSchema must strip unknown `role` field and require >= 1 allowed field
  const strippedRoleOnly = team.updateTeamMemberSchema.safeParse({
    role: "owner",
  });
  assert.equal(strippedRoleOnly.success, false);

  const validUpdate = team.updateTeamMemberSchema.safeParse({
    displayName: "Dr. Priya",
    isActive: true,
    role: "owner",
  });
  assert.equal(validUpdate.success, true);
  assert.equal("role" in validUpdate.data, false);
  // Omitted optional text fields must stay undefined rather than overwriting existing DB values with null
  assert.equal(validUpdate.data.jobTitle, undefined);
  assert.equal(validUpdate.data.counterLabel, undefined);

  assert.equal(
    team.acceptStaffInviteSchema.safeParse({ token: "short" }).success,
    false,
  );
  assert.equal(
    team.acceptStaffInviteSchema.safeParse({ token: "a".repeat(64) }).success,
    true,
  );
});

test("Resend auth, payment, and staff invite email templates render cleanly and escape HTML", () => {
  const origKey = process.env.RESEND_API_KEY;
  const origFrom = process.env.RESEND_FROM_EMAIL;
  try {
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM_EMAIL;
    const resendMod = loadTsModule("src/lib/email/resend.ts");
    assert.equal(resendMod.isResendConfigured(), false);
    process.env.RESEND_API_KEY = "re_test_dummy_key";
    process.env.RESEND_FROM_EMAIL = "Slotwise <noreply@example.com>";
    assert.equal(resendMod.isResendConfigured(), true);
  } finally {
    if (origKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = origKey;
    if (origFrom === undefined) delete process.env.RESEND_FROM_EMAIL;
    else process.env.RESEND_FROM_EMAIL = origFrom;
  }

  const templates = loadTsModule("src/lib/email/templates.ts");

  const verify = templates.renderAuthVerificationEmail({
    appUrl: "https://slotwise-staging.vercel.app",
    actionUrl: "https://slotwise-staging.vercel.app/auth/callback?token_hash=abc",
    fullName: '<script>alert("xss")</script>',
  });
  assert.match(verify.subject, /Verify your Slotwise email/i);
  assert.doesNotMatch(verify.html, /<script>/);
  assert.match(verify.html, /&lt;script&gt;/);

  const reset = templates.renderPasswordResetEmail({
    appUrl: "https://slotwise-staging.vercel.app",
    actionUrl: "https://slotwise-staging.vercel.app/auth/callback?token_hash=xyz",
  });
  assert.match(reset.subject, /Reset your Slotwise password/i);
  assert.match(reset.html, /Reset Password/);

  for (const tplName of [
    "payment_failed",
    "payment_refund_processed",
    "payment_refund_failed",
    "staff_invite",
  ]) {
    const out = templates.renderNotificationEmail(tplName, {
      appUrl: "https://slotwise-staging.vercel.app",
      businessId: "11111111-1111-4111-8111-111111111111",
      businessName: "Greenleaf Clinic",
      businessSlug: "greenleaf-clinic",
      timezone: "Asia/Kolkata",
      bookingCode: tplName === "staff_invite" ? "INVITE" : "SW-1001",
      serviceName: "Consultation",
      startAt: "2026-12-25T10:00:00Z",
      endAt: "2026-12-25T10:30:00Z",
      customerName: "Asha",
      inviteRole: "staff",
      inviteAcceptUrl: "https://slotwise-staging.vercel.app/invites/accept?token=abc",
      paymentAmountDisplay: "INR 500.00",
      paymentFailureReason: "Card declined",
    });
    assert.ok(out.subject.length > 0);
    assert.ok(out.html.includes("<!DOCTYPE html>"));
    assert.ok(out.text.length > 0);
  }
});

test("security guards on team, invite, auth, cancel, and storefront-config routes remain enforced", () => {
  const storefrontCfg = fs.readFileSync(
    path.join(ROOT, "src/lib/payments/storefront-config.ts"),
    "utf8",
  );
  // Helper reads tokens internally only to verify connection completeness, never returning them to storefront props.
  assert.match(storefrontCfg, /return\s*\{\s*enabled:\s*(?:true|false)/);
  assert.doesNotMatch(
    storefrontCfg,
    /return\s*\{[^}]*(public_token|publicToken|access_token_encrypted)/s,
  );

  const acceptRoute = fs.readFileSync(
    path.join(ROOT, "src/app/api/v1/invites/accept/route.ts"),
    "utf8",
  );
  assert.match(acceptRoute, /isUserEmailVerified/);
  assert.match(acceptRoute, /createHash\("sha256"\)/);
  assert.match(acceptRoute, /enforceRateLimits/);

  const cancelRoute = fs.readFileSync(
    path.join(ROOT, "src/app/api/v1/payments/cancel/route.ts"),
    "utf8",
  );
  assert.match(cancelRoute, /authorizeAndCancelPaymentHold/);
  assert.match(cancelRoute, /GUEST_CANCEL_COOKIE_NAME/);

  const checkoutSvcSrc = fs.readFileSync(
    path.join(ROOT, "src/lib/payments/checkout-service.ts"),
    "utf8",
  );
  assert.match(checkoutSvcSrc, /aptRow\.customer_id/);
  assert.match(checkoutSvcSrc, /authenticatedUserId !== aptRow\.customer_id/);

  const authSignupRoute = fs.readFileSync(
    path.join(ROOT, "src/app/api/v1/auth/signup/route.ts"),
    "utf8",
  );
  assert.match(authSignupRoute, /enforceRateLimits/);
  assert.match(authSignupRoute, /provider:\s*"supabase_default"/);

  const authResetRoute = fs.readFileSync(
    path.join(ROOT, "src/app/api/v1/auth/reset-password/route.ts"),
    "utf8",
  );
  assert.match(authResetRoute, /enforceRateLimits/);
  assert.match(authResetRoute, /provider:\s*"supabase_default"/);
});

test("appointment rescheduling schema, API SQLSTATE mapping, and pagination contracts are enforced", () => {
  const bookingSchemas = loadTsModule("src/schemas/booking.ts");

  assert.equal(
    bookingSchemas.rescheduleAppointmentSchema.safeParse({
      startAt: "2026-12-26T10:30:00.000Z",
    }).success,
    true,
  );
  assert.equal(
    bookingSchemas.rescheduleAppointmentSchema.safeParse({
      startAt: "not-a-timestamp",
    }).success,
    false,
  );
  assert.equal(
    bookingSchemas.rescheduleAppointmentSchema.safeParse({
      startAt: "2026-12-26T10:30:00.000Z",
      staffId: "invalid-uuid",
    }).success,
    false,
  );

  const rescheduleRoute = fs.readFileSync(
    path.join(
      ROOT,
      "src/app/api/v1/businesses/[businessId]/appointments/[appointmentId]/reschedule/route.ts",
    ),
    "utf8",
  );
  assert.match(rescheduleRoute, /requireApiBusinessAccess/);
  assert.match(rescheduleRoute, /reschedule_appointment/);
  assert.match(rescheduleRoute, /"P0002"/);
  assert.match(rescheduleRoute, /"22023"/);
  assert.match(rescheduleRoute, /"23P01"/);
  assert.match(rescheduleRoute, /appointment\.rescheduled/);
  assert.match(rescheduleRoute, /flushPendingNotificationsSafely/);

  const aptListRoute = fs.readFileSync(
    path.join(ROOT, "src/app/api/v1/businesses/[businessId]/appointments/route.ts"),
    "utf8",
  );
  assert.match(aptListRoute, /\.range\(fromIndex,\s*toIndex\)/);
  assert.match(aptListRoute, /totalPages:/);

  const templates = loadTsModule("src/lib/email/templates.ts");
  const rescheduledMail = templates.renderNotificationEmail(
    "booking_rescheduled",
    {
      appUrl: "https://slotwise-staging.vercel.app",
      businessId: "11111111-1111-4111-8111-111111111111",
      businessName: "Greenleaf Clinic",
      businessSlug: "greenleaf-clinic",
      timezone: "Asia/Kolkata",
      bookingCode: "SW-PAID-02",
      serviceName: "Consultation <script>bad</script>",
      startAt: "2026-12-26T10:30:00Z",
      endAt: "2026-12-26T11:00:00Z",
    },
  );
  assert.match(rescheduledMail.subject, /rescheduled/i);
  assert.doesNotMatch(rescheduledMail.html, /<script>/);
});

test("outbox processor handles non-appointment staff_invite & failure retries cleanly", async () => {
  const updatedOutboxRows = [];
  const fakeAdmin = {
    rpc: async () => ({
      data: [
        {
          id: 99,
          idempotency_key: "invite:1",
          recipient_email: "invitee@example.com",
          template_name: "staff_invite",
          payload: {
            businessId: "11111111-1111-4111-8111-111111111111",
            businessName: "Greenleaf Clinic",
            inviteRole: "staff",
            inviteAcceptUrl:
              "https://slotwise-staging.vercel.app/invites/accept?token=abc",
            inviteExpiresAt: "2027-01-01T00:00:00Z",
          },
          attempts: 1,
          max_attempts: 5,
          created_at: "2026-12-24T00:00:00Z",
        },
      ],
      error: null,
    }),
    from: (table) => {
      if (table === "businesses") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "11111111-1111-4111-8111-111111111111",
                  name: "Greenleaf Clinic",
                  slug: "greenleaf-clinic",
                  logo_url: null,
                  email: "clinic@example.com",
                  phone: "+91 9000000000",
                  address_line1: "42 MG Road",
                  city: "Bengaluru",
                  state: "KA",
                  postal_code: "560001",
                  country: "IN",
                  timezone: "Asia/Kolkata",
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "notification_outbox") {
        return {
          update: (vals) => ({
            eq: async () => {
              updatedOutboxRows.push(vals);
              return { error: null };
            },
          }),
        };
      }
      return {
        insert: async () => ({ error: null }),
      };
    },
  };

  const outbox = loadTsModule("src/lib/notifications/outbox.ts", {
    "@/lib/supabase/admin": {
      createSupabaseAdminClient: () => fakeAdmin,
    },
  });

  let capturedEmail = null;
  const resOk = await outbox.processNotificationOutbox({
    limit: 10,
    adminClient: fakeAdmin,
    sendEmailFn: async (input) => {
      capturedEmail = input;
      return { ok: true, status: 200, messageId: "msg_resend_123" };
    },
  });

  assert.equal(resOk.sent, 1);
  assert.equal(resOk.failed, 0);
  assert.equal(capturedEmail?.to, "invitee@example.com");
  assert.match(capturedEmail?.html ?? "", /invites\/accept\?token=abc/);
  assert.equal(updatedOutboxRows[0]?.status, "sent");

  const resRetry = await outbox.processNotificationOutbox({
    limit: 10,
    adminClient: fakeAdmin,
    sendEmailFn: async () => ({
      ok: false,
      provider: "resend",
      httpStatus: 429,
      retryable: true,
      permanent: false,
      error: "Rate limited by upstream mailer",
    }),
  });
  assert.equal(resRetry.sent, 0);
  assert.equal(resRetry.failed, 1);
  assert.equal(resRetry.results[0]?.retryScheduled, true);
});
