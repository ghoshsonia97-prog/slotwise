import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import http from "node:http";
import { expect, test, type BrowserContext } from "@playwright/test";

const ROOT = process.cwd();
const E2E_PORT = 3009;
const BASE_URL = `http://127.0.0.1:${E2E_PORT}`;

const BIZ_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_USER_ID = "22222222-2222-4222-8222-222222222222";
const STAFF_USER_ID = "33333333-3333-4333-8333-333333333333";
const ADMIN_USER_ID = "44444444-4444-4444-8444-444444444444";
const INVITEE_USER_ID = "55555555-5555-4555-8555-555555555555";
const SERVICE_FREE_ID = "66666666-6666-4666-8666-666666666661";
const SERVICE_PAID_ID = "66666666-6666-4666-8666-666666666662";
const SERVICE_VENUE_ID = "66666666-6666-4666-8666-666666666663";
const OTHER_BIZ_ID = "99999999-9999-4999-8999-999999999999";
const APT_FREE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const APT_PAID_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const APT_HOLD_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
const APT_ABND_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";
const INVITE_RAW_TOKEN = "a".repeat(64);
const INVITE_TOKEN_HASH = crypto
  .createHash("sha256")
  .update(INVITE_RAW_TOKEN, "utf8")
  .digest("hex");

function tomorrowIsoDate(): string {
  const d = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

function makeMockDatabase() {
  const futureStart = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
  const futureEnd = new Date(futureStart.getTime() + 30 * 60 * 1000);

  const users: Record<
    string,
    {
      id: string;
      email: string;
      email_confirmed_at: string;
      app_metadata: Record<string, unknown>;
      user_metadata: Record<string, unknown>;
    }
  > = {
    "token-owner": {
      id: OWNER_USER_ID,
      email: "owner@greenleaf.example",
      email_confirmed_at: "2026-12-01T00:00:00.000Z",
      app_metadata: { platform_role: "user" },
      user_metadata: { full_name: "Dr. Meera Owner" },
    },
    "token-staff": {
      id: STAFF_USER_ID,
      email: "staff@greenleaf.example",
      email_confirmed_at: "2026-12-01T00:00:00.000Z",
      app_metadata: { platform_role: "user" },
      user_metadata: { full_name: "Arjun Staff" },
    },
    "token-admin": {
      id: ADMIN_USER_ID,
      email: "admin@slotwise.example",
      email_confirmed_at: "2026-12-01T00:00:00.000Z",
      app_metadata: { platform_role: "admin" },
      user_metadata: { full_name: "Platform Admin" },
    },
    "token-invitee": {
      id: INVITEE_USER_ID,
      email: "invitee@greenleaf.example",
      email_confirmed_at: "2026-12-01T00:00:00.000Z",
      app_metadata: { platform_role: "user" },
      user_metadata: { full_name: "New Team Member" },
    },
  };

  const tables: Record<string, Array<Record<string, unknown>>> = {
    categories: [
      {
        id: "cat-clinic",
        slug: "clinic",
        name: "Clinic & Consultation",
        icon: "Stethoscope",
        description: "Appointments and patient queue consultations.",
        default_booking_mode: "slot",
        default_slot_duration: 30,
        is_active: true,
        sort_order: 1,
      },
    ],
    profiles: [
      {
        id: OWNER_USER_ID,
        email: "owner@greenleaf.example",
        full_name: "Dr. Meera Owner",
        phone: "+91 9876543210",
        role: "business_owner",
        platform_role: "user",
        email_reminders_enabled: true,
        created_at: "2026-12-01T00:00:00Z",
      },
      {
        id: STAFF_USER_ID,
        email: "staff@greenleaf.example",
        full_name: "Arjun Staff",
        phone: null,
        role: "customer",
        platform_role: "user",
        email_reminders_enabled: true,
        created_at: "2026-12-01T00:00:00Z",
      },
      {
        id: ADMIN_USER_ID,
        email: "admin@slotwise.example",
        full_name: "Platform Admin",
        phone: null,
        role: "customer",
        platform_role: "admin",
        email_reminders_enabled: true,
        created_at: "2026-12-01T00:00:00Z",
      },
      {
        id: INVITEE_USER_ID,
        email: "invitee@greenleaf.example",
        full_name: "New Team Member",
        phone: null,
        role: "customer",
        platform_role: "user",
        email_reminders_enabled: true,
        created_at: "2026-12-01T00:00:00Z",
      },
    ],
    businesses: [
      {
        id: BIZ_ID,
        owner_id: OWNER_USER_ID,
        category_id: "cat-clinic",
        name: "Greenleaf Clinic",
        slug: "greenleaf-clinic",
        description: "Comprehensive outpatient care & consultations.",
        logo_url: null,
        cover_image_url: null,
        email: "clinic@greenleaf.example",
        phone: "+91 9876543210",
        address_line1: "42 MG Road",
        city: "Bengaluru",
        state: "KA",
        postal_code: "560001",
        country: "IN",
        timezone: "Asia/Kolkata",
        currency: "INR",
        status: "active",
        is_published: true,
        booking_mode: "both",
        max_booking_advance_days: 30,
        min_booking_notice_hours: 0,
        cancellation_window_hours: 2,
        require_booking_approval: false,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
    ],
    public_businesses: [
      {
        id: BIZ_ID,
        category_id: "cat-clinic",
        name: "Greenleaf Clinic",
        slug: "greenleaf-clinic",
        description: "Comprehensive outpatient care & consultations.",
        logo_url: null,
        cover_image_url: null,
        email: "clinic@greenleaf.example",
        phone: "+91 9876543210",
        address_line1: "42 MG Road",
        city: "Bengaluru",
        state: "KA",
        postal_code: "560001",
        country: "IN",
        timezone: "Asia/Kolkata",
        currency: "INR",
        status: "active",
        booking_mode: "both",
        slot_interval_minutes: 30,
        min_booking_notice_minutes: 0,
        max_booking_advance_days: 30,
        min_booking_notice_hours: 0,
        cancellation_window_hours: 2,
        require_account_for_booking: false,
        auto_confirm_bookings: true,
      },
    ],
    business_hours: Array.from({ length: 7 }, (_, day) => ({
      id: `hrs-${day}`,
      business_id: BIZ_ID,
      day_of_week: day,
      is_closed: false,
      open_time: "09:00:00",
      close_time: "18:00:00",
    })),
    business_closures: [],
    services: [
      {
        id: SERVICE_FREE_ID,
        business_id: BIZ_ID,
        name: "Initial Screening",
        description: "Complimentary 30-minute triage.",
        duration_minutes: 30,
        buffer_before_minutes: 0,
        buffer_after_minutes: 0,
        price: 0,
        currency: "INR",
        mode: "appointment_only",
        is_active: true,
        is_public: true,
        sort_order: 1,
        created_at: "2026-12-01T00:00:00Z",
      },
      {
        id: SERVICE_PAID_ID,
        business_id: BIZ_ID,
        name: "Specialist Consultation",
        description: "Online prepayment consultation with specialist.",
        duration_minutes: 30,
        buffer_before_minutes: 0,
        buffer_after_minutes: 0,
        price: 500,
        currency: "INR",
        mode: "appointment_only",
        is_active: true,
        is_public: true,
        sort_order: 2,
        created_at: "2026-12-01T00:00:01Z",
      },
      {
        id: SERVICE_VENUE_ID,
        business_id: BIZ_ID,
        name: "Executive Wellness Consult",
        description: "Pay-at-venue international consultation.",
        duration_minutes: 30,
        buffer_before_minutes: 0,
        buffer_after_minutes: 0,
        price: 120,
        currency: "USD",
        mode: "appointment_only",
        is_active: true,
        is_public: true,
        sort_order: 3,
        created_at: "2026-12-01T00:00:02Z",
      },
    ],
    business_members: [
      {
        id: "77777777-7777-4777-8777-777777777771",
        business_id: BIZ_ID,
        user_id: OWNER_USER_ID,
        role: "owner",
        display_name: "Dr. Meera Owner",
        job_title: "Medical Director",
        counter_label: "Room 1",
        is_active: true,
        is_accepting_queue: true,
        created_at: "2026-12-01T00:00:00Z",
      },
      {
        id: "77777777-7777-4777-8777-777777777772",
        business_id: BIZ_ID,
        user_id: STAFF_USER_ID,
        role: "staff",
        display_name: "Arjun Staff",
        job_title: "Nurse",
        counter_label: "Desk A",
        is_active: true,
        is_accepting_queue: true,
        created_at: "2026-12-02T00:00:00Z",
      },
    ],
    public_business_staff: [
      {
        id: "77777777-7777-4777-8777-777777777771",
        business_id: BIZ_ID,
        display_name: "Dr. Meera Owner",
        job_title: "Medical Director",
        counter_label: "Room 1",
        is_accepting_queue: true,
      },
    ],
    staff_invites: [
      {
        id: "88888888-8888-4888-8888-888888888881",
        business_id: BIZ_ID,
        email: "invitee@greenleaf.example",
        role: "staff",
        token_hash: INVITE_TOKEN_HASH,
        status: "pending",
        invited_by: OWNER_USER_ID,
        expires_at: "2027-01-01T00:00:00Z",
        accepted_at: null,
        created_at: "2026-12-20T00:00:00Z",
      },
    ],
    business_payment_accounts: [
      {
        id: "pay-acc-1",
        business_id: BIZ_ID,
        provider: "razorpay",
        connection_status: "connected",
        account_id: "acc_rzp_mock_1",
        public_token: "rzp_test_pub_e2e",
        access_token_encrypted: "enc_mock_ciphertext",
        supported_currencies: ["INR"],
        connected_at: "2026-12-10T00:00:00Z",
        updated_at: "2026-12-10T00:00:00Z",
      },
    ],
    staff_services: [],
    staff_schedules: [],
    staff_time_off: [],
    appointments: [
      {
        id: APT_FREE_ID,
        business_id: BIZ_ID,
        service_id: SERVICE_FREE_ID,
        staff_id: "77777777-7777-4777-8777-777777777771",
        customer_id: null,
        booking_code: "SW-FREE-01",
        customer_name: "Visible Free Customer",
        customer_email: "free@example.com",
        customer_phone: "+91 9000000001",
        service_name_snapshot: "Initial Screening",
        price_snapshot: 0,
        currency_snapshot: "INR",
        start_at: futureStart.toISOString(),
        end_at: futureEnd.toISOString(),
        blocked_start_at: futureStart.toISOString(),
        blocked_end_at: futureEnd.toISOString(),
        status: "confirmed",
        payment_required: false,
        checkin_token: null,
        notes: null,
        cancellation_reason: null,
        checked_in_at: null,
        started_at: null,
        completed_at: null,
        cancelled_at: null,
        created_at: "2026-12-22T09:00:00Z",
      },
      {
        id: APT_PAID_ID,
        business_id: BIZ_ID,
        service_id: SERVICE_PAID_ID,
        staff_id: "77777777-7777-4777-8777-777777777771",
        customer_id: null,
        booking_code: "SW-PAID-02",
        customer_name: "Visible Paid Customer",
        customer_email: "paid@example.com",
        customer_phone: "+91 9000000002",
        service_name_snapshot: "Specialist Consultation",
        price_snapshot: 500,
        currency_snapshot: "INR",
        start_at: futureStart.toISOString(),
        end_at: futureEnd.toISOString(),
        blocked_start_at: futureStart.toISOString(),
        blocked_end_at: futureEnd.toISOString(),
        status: "confirmed",
        payment_required: true,
        checkin_token: "chk_e2e_paid_token",
        notes: null,
        cancellation_reason: null,
        checked_in_at: null,
        started_at: null,
        completed_at: null,
        cancelled_at: null,
        created_at: "2026-12-22T10:00:00Z",
      },
      {
        id: APT_HOLD_ID,
        business_id: BIZ_ID,
        service_id: SERVICE_PAID_ID,
        staff_id: "77777777-7777-4777-8777-777777777771",
        customer_id: null,
        booking_code: "SW-HOLD-99",
        customer_name: "Hidden Pending Hold",
        customer_email: "hold@example.com",
        customer_phone: "+91 9000000003",
        service_name_snapshot: "Specialist Consultation",
        price_snapshot: 500,
        currency_snapshot: "INR",
        start_at: futureStart.toISOString(),
        end_at: futureEnd.toISOString(),
        blocked_start_at: futureStart.toISOString(),
        blocked_end_at: futureEnd.toISOString(),
        status: "pending_payment",
        payment_required: true,
        checkin_token: null,
        notes: null,
        cancellation_reason: null,
        checked_in_at: null,
        started_at: null,
        completed_at: null,
        cancelled_at: null,
        created_at: "2026-12-22T11:00:00Z",
      },
      {
        id: APT_ABND_ID,
        business_id: BIZ_ID,
        service_id: SERVICE_PAID_ID,
        staff_id: "77777777-7777-4777-8777-777777777771",
        customer_id: null,
        booking_code: "SW-ABND-98",
        customer_name: "Hidden Abandoned Unpaid",
        customer_email: "abandoned@example.com",
        customer_phone: "+91 9000000004",
        service_name_snapshot: "Specialist Consultation",
        price_snapshot: 500,
        currency_snapshot: "INR",
        start_at: futureStart.toISOString(),
        end_at: futureEnd.toISOString(),
        blocked_start_at: futureStart.toISOString(),
        blocked_end_at: futureEnd.toISOString(),
        status: "cancelled",
        payment_required: true,
        checkin_token: null,
        notes: null,
        cancellation_reason: "payment_hold_expired",
        checked_in_at: null,
        started_at: null,
        completed_at: null,
        cancelled_at: "2026-12-22T11:15:00Z",
        created_at: "2026-12-22T11:05:00Z",
      },
    ],
    payment_orders: [
      {
        id: "po-e2e-1",
        appointment_id: APT_PAID_ID,
        business_id: BIZ_ID,
        provider: "razorpay",
        provider_order_id: "order_e2e_paid",
        provider_payment_id: "pay_e2e_paid",
        amount_minor: 50000,
        refunded_minor: 0,
        currency: "INR",
        status: "paid",
        paid_at: "2026-12-22T10:01:00Z",
        expires_at: null,
        created_at: "2026-12-22T10:00:00Z",
        updated_at: "2026-12-22T10:01:00Z",
      },
    ],
    payment_refund_attempts: [
      {
        id: "ref-e2e-1",
        payment_order_id: "po-e2e-1",
        business_id: BIZ_ID,
        appointment_id: APT_PAID_ID,
        attempt_number: 1,
        intended_amount_subunits: 10000,
        currency: "INR",
        provider_refund_amount_subunits: null,
        provider_status: "failed",
        status: "refund_failed",
        provider_refund_id: null,
        reason: "Mock bank gateway timeout",
        requested_at: "2026-12-22T12:00:00Z",
        processed_at: null,
        created_at: "2026-12-22T12:00:00Z",
        updated_at: "2026-12-22T12:00:00Z",
      },
    ],
    payment_webhook_events: [
      {
        id: "wh-e2e-1",
        provider: "razorpay",
        event_id: "evt_e2e_1",
        event_type: "payment.captured",
        razorpay_account_id: "acc_rzp_mock_1",
        business_id: BIZ_ID,
        payment_order_id: "po-e2e-1",
        processing_status: "processed",
        attempt_count: 1,
        error_message: null,
        received_at: "2026-12-22T10:01:00Z",
        processed_at: "2026-12-22T10:01:01Z",
      },
    ],
    audit_logs: [],
    in_app_notifications: [],
    notification_outbox: [],
    platform_billing_settings: [
      {
        id: true,
        default_trial_days: 14,
        grace_period_days: 3,
        enforce_plan_limits: false,
        updated_at: "2026-12-20T00:00:00Z",
      },
    ],
    subscription_plans: [
      {
        id: "plan-starter",
        slug: "starter",
        name: "Starter",
        description: "Essential scheduling for solo practitioners.",
        monthly_price_subunits: 0,
        annual_price_subunits: 0,
        currency: "INR",
        is_public: true,
        is_active: true,
        is_custom_starting_at: false,
        sort_order: 1,
        features: ["One business account", "Up to 50 appointments per month"],
        entitlements: {
          max_monthly_appointments: 50,
          max_staff_members: 1,
          analytics_tier: "basic",
          custom_branding: false,
          automated_reminders: false,
          priority_support: false,
        },
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
      {
        id: "plan-pro",
        slug: "professional",
        name: "Professional",
        description: "Daily operations, reminders, and performance tracking.",
        monthly_price_subunits: 49900,
        annual_price_subunits: 499000,
        currency: "INR",
        is_public: true,
        is_active: true,
        is_custom_starting_at: false,
        sort_order: 2,
        features: ["Everything in Starter", "Unlimited appointments (fair-use)"],
        entitlements: {
          max_monthly_appointments: null,
          max_staff_members: 3,
          analytics_tier: "standard",
          custom_branding: true,
          automated_reminders: true,
          priority_support: false,
        },
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
      {
        id: "plan-plus",
        slug: "business_plus",
        name: "Business Plus",
        description: "Multi-staff scheduling and advanced revenue analytics.",
        monthly_price_subunits: 99900,
        annual_price_subunits: 999000,
        currency: "INR",
        is_public: true,
        is_active: true,
        is_custom_starting_at: false,
        sort_order: 3,
        features: ["Everything in Professional", "Advanced analytics"],
        entitlements: {
          max_monthly_appointments: null,
          max_staff_members: 15,
          analytics_tier: "advanced",
          custom_branding: true,
          automated_reminders: true,
          priority_support: true,
        },
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
      {
        id: "plan-custom",
        slug: "custom",
        name: "Custom",
        description: "Tailored multi-desk deployments and workflows.",
        monthly_price_subunits: 199900,
        annual_price_subunits: 1999000,
        currency: "INR",
        is_public: true,
        is_active: true,
        is_custom_starting_at: true,
        sort_order: 4,
        features: ["Custom staff & booking allowances"],
        entitlements: {
          max_monthly_appointments: null,
          max_staff_members: null,
          analytics_tier: "custom",
          custom_branding: true,
          automated_reminders: true,
          priority_support: true,
        },
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
    ],
    business_subscriptions: [
      {
        id: "sub-e2e-1",
        business_id: BIZ_ID,
        owner_id: OWNER_USER_ID,
        plan_id: "plan-starter",
        pending_plan_id: null,
        billing_interval: "monthly",
        status: "active",
        trial_starts_at: null,
        trial_ends_at: null,
        current_period_start: null,
        current_period_end: null,
        grace_ends_at: null,
        cancel_at_period_end: false,
        cancelled_at: null,
        expired_at: null,
        provider: null,
        provider_subscription_id: null,
        admin_notes: null,
        last_override_by: null,
        last_override_at: null,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
    ],
    owner_trial_history: [],
    subscription_invoices: [],
    subscription_payment_attempts: [],
    business_referrals: [],
    referral_conversions: [],
  };

  return { users, tables };
}

function matchesFilter(row: Record<string, unknown>, key: string, rawVal: string): boolean {
  if (key === "or") {
    const inner = rawVal.replace(/^\(/, "").replace(/\)$/, "");
    return inner.split(",").some((clause) => {
      const firstDot = clause.indexOf(".");
      if (firstDot <= 0) return false;
      const col = clause.slice(0, firstDot);
      const rest = clause.slice(firstDot + 1);
      return matchesFilter(row, col, rest);
    });
  }
  if (rawVal.startsWith("eq.")) {
    const target = rawVal.slice(3);
    const val = row[key];
    if (target === "true") return val === true;
    if (target === "false") return val === false;
    return String(val ?? "") === target;
  }
  if (rawVal.startsWith("in.")) {
    const vals = rawVal
      .slice(3)
      .replace(/^\(/, "")
      .replace(/\)$/, "")
      .split(",")
      .map((s) => s.replace(/^"|"$/g, ""));
    return vals.includes(String(row[key] ?? ""));
  }
  if (rawVal === "not.is.null") {
    return row[key] !== null && row[key] !== undefined;
  }
  if (rawVal === "is.null") {
    return row[key] === null || row[key] === undefined;
  }
  if (rawVal.startsWith("not.in.")) {
    const vals = rawVal
      .slice(7)
      .replace(/^\(/, "")
      .replace(/\)$/, "")
      .split(",")
      .map((s) => s.replace(/^"|"$/g, ""));
    return !vals.includes(String(row[key] ?? ""));
  }
  if (rawVal.startsWith("gte.")) {
    return String(row[key] ?? "") >= rawVal.slice(4);
  }
  if (rawVal.startsWith("gt.")) {
    return String(row[key] ?? "") > rawVal.slice(3);
  }
  if (rawVal.startsWith("lt.")) {
    return String(row[key] ?? "") < rawVal.slice(3);
  }
  return true;
}

function enrichRow(
  table: string,
  row: Record<string, unknown>,
  tables: Record<string, Array<Record<string, unknown>>>,
  selectParam: string | null,
): Record<string, unknown> {
  const out = { ...row };
  if (selectParam && selectParam.includes("business:businesses(")) {
    out.business =
      tables.businesses.find((b) => b.id === row.business_id) ?? null;
  }
  if (selectParam && selectParam.includes("service:services(")) {
    out.service =
      tables.services.find((s) => s.id === row.service_id) ?? null;
  }
  if (selectParam && selectParam.includes("categories(")) {
    out.categories =
      tables.categories.find((c) => c.id === row.category_id) ?? null;
  }
  if (selectParam && selectParam.includes("profiles(")) {
    out.profiles =
      tables.profiles.find((p) => p.id === (row.user_id ?? row.owner_id)) ?? null;
  }
  return out;
}

function startMockSupabaseServer(db: ReturnType<typeof makeMockDatabase>): Promise<{
  server: http.Server;
  port: number;
}> {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const bodyStr = Buffer.concat(chunks).toString("utf8");

      const sendJson = (
        status: number,
        payload: unknown,
        extraHeaders: Record<string, string> = {},
      ) => {
        res.writeHead(status, {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Headers": "*",
          "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,HEAD,OPTIONS",
          ...extraHeaders,
        });
        if (req.method === "HEAD") {
          res.end();
        } else {
          res.end(JSON.stringify(payload));
        }
      };

      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Headers": "*",
          "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,HEAD,OPTIONS",
        });
        res.end();
        return;
      }

      if (url.pathname === "/auth/v1/user") {
        const auth = req.headers.authorization ?? "";
        const tok = auth.replace(/^Bearer\s+/i, "").trim();
        const user = db.users[tok];
        if (!user) {
          sendJson(401, { error: "invalid_token", message: "Unauthorized" });
          return;
        }
        sendJson(200, user);
        return;
      }

      if (url.pathname.startsWith("/rest/v1/rpc/")) {
        const fnName = url.pathname.replace("/rest/v1/rpc/", "");
        if (fnName === "reschedule_appointment") {
          const body = bodyStr ? JSON.parse(bodyStr) : {};
          const existing = db.tables.appointments.find(
            (a) => a.id === body.p_appointment_id,
          );
          if (!existing) {
            sendJson(404, { code: "P0002", message: "Appointment not found" });
            return;
          }
          const startDate = new Date(body.p_new_start_at);
          const endDate = new Date(startDate.getTime() + 30 * 60 * 1000);
          existing.start_at = startDate.toISOString();
          existing.end_at = endDate.toISOString();
          existing.blocked_start_at = startDate.toISOString();
          existing.blocked_end_at = endDate.toISOString();
          if (body.p_new_staff_id) existing.staff_id = body.p_new_staff_id;
          sendJson(200, existing);
          return;
        }
        if (fnName === "check_rate_limit") {
          sendJson(200, { allowed: true, current_count: 1 });
          return;
        }
        if (fnName === "get_available_slots") {
          const d = tomorrowIsoDate();
          sendJson(200, [
            {
              slot_start: `${d}T04:30:00.000Z`,
              slot_end: `${d}T05:00:00.000Z`,
              staff_id: "77777777-7777-4777-8777-777777777771",
              staff_name: "Dr. Meera Owner",
            },
            {
              slot_start: `${d}T05:00:00.000Z`,
              slot_end: `${d}T05:30:00.000Z`,
              staff_id: "77777777-7777-4777-8777-777777777771",
              staff_name: "Dr. Meera Owner",
            },
          ]);
          return;
        }
        if (fnName === "book_appointment") {
          const body = bodyStr ? JSON.parse(bodyStr) : {};
          const token = `chk_free_${Date.now()}`;
          const newId = `apt-${Date.now()}`;
          const created = {
            id: newId,
            business_id: body.p_business_id ?? BIZ_ID,
            service_id: body.p_service_id ?? SERVICE_FREE_ID,
            staff_id: "77777777-7777-4777-8777-777777777771",
            customer_id: body.p_customer_id ?? null,
            booking_code: "SW-FREE-NEW",
            customer_name: body.p_customer_name ?? "E2E Customer",
            customer_email: body.p_customer_email ?? "e2e@example.com",
            customer_phone: body.p_customer_phone ?? null,
            service_name_snapshot: "Initial Screening",
            price_snapshot: 0,
            currency_snapshot: "INR",
            start_at: body.p_start_at ?? `${tomorrowIsoDate()}T04:30:00.000Z`,
            end_at: `${tomorrowIsoDate()}T05:00:00.000Z`,
            blocked_start_at: body.p_start_at ?? `${tomorrowIsoDate()}T04:30:00.000Z`,
            blocked_end_at: `${tomorrowIsoDate()}T05:00:00.000Z`,
            status: "confirmed",
            payment_required: false,
            checkin_token: token,
            notes: body.p_notes ?? null,
            cancellation_reason: null,
            checked_in_at: null,
            started_at: null,
            completed_at: null,
            cancelled_at: null,
            created_at: new Date().toISOString(),
          };
          db.tables.appointments.push(created);
          sendJson(200, created);
          return;
        }
        if (fnName === "start_business_trial") {
          const body = bodyStr ? JSON.parse(bodyStr) : {};
          const existingTrial = db.tables.owner_trial_history.find(
            (t) => t.owner_id === body.p_owner_id,
          );
          if (existingTrial) {
            sendJson(200, [
              {
                started: false,
                reason: "owner_trial_already_used",
                subscription_id: null,
                trial_ends_at: null,
              },
            ]);
            return;
          }
          const trialEnds = new Date(Date.now() + 14 * 86400_000).toISOString();
          db.tables.owner_trial_history.push({
            owner_id: body.p_owner_id,
            first_trial_business_id: body.p_business_id,
            trial_plan_slug: "professional",
            trial_started_at: new Date().toISOString(),
            trial_ends_at: trialEnds,
          });
          const sub = db.tables.business_subscriptions.find(
            (s) => s.business_id === body.p_business_id,
          );
          if (sub) {
            sub.plan_id = "plan-pro";
            sub.status = "trialing";
            sub.trial_ends_at = trialEnds;
          }
          sendJson(200, [
            {
              started: true,
              reason: "started",
              subscription_id: sub?.id ?? "sub-e2e-1",
              trial_ends_at: trialEnds,
            },
          ]);
          return;
        }
        if (fnName === "request_subscription_plan_change") {
          const body = bodyStr ? JSON.parse(bodyStr) : {};
          const plan = db.tables.subscription_plans.find(
            (p) => p.slug === body.p_plan_slug && p.is_active === true,
          );
          const sub = db.tables.business_subscriptions.find(
            (s) => s.business_id === body.p_business_id,
          );
          if (!plan || !sub) {
            sendJson(404, { code: "P0002", message: "PLAN_NOT_FOUND" });
            return;
          }
          const price =
            body.p_billing_interval === "annual"
              ? Number(plan.annual_price_subunits)
              : Number(plan.monthly_price_subunits);
          if (price === 0) {
            sub.plan_id = plan.id;
            sub.pending_plan_id = null;
            sub.billing_interval = body.p_billing_interval;
            sub.status = "active";
            sendJson(200, [
              {
                outcome: "activated_free",
                status: "active",
                invoice_id: null,
                invoice_number: null,
                reused_invoice: false,
              },
            ]);
            return;
          }
          const nextStatus =
            sub.status === "trialing" || sub.status === "active"
              ? sub.status
              : "incomplete";
          const existing = db.tables.subscription_invoices.find(
            (i) =>
              i.business_id === body.p_business_id &&
              i.subscription_id === sub.id &&
              i.plan_id === plan.id &&
              i.billing_interval === body.p_billing_interval &&
              Number(i.amount_subunits) === price &&
              i.status === "open",
          );
          let invId = existing?.id ?? null;
          let invNumber = existing?.invoice_number ?? null;
          const reused = Boolean(existing);
          if (!reused) {
            invId = `inv-e2e-${Date.now()}`;
            invNumber = String(body.p_invoice_number);
            db.tables.subscription_invoices.push({
              id: invId,
              invoice_number: invNumber,
              business_id: body.p_business_id,
              subscription_id: sub.id,
              plan_id: plan.id,
              billing_interval: body.p_billing_interval,
              amount_subunits: price,
              currency: String(plan.currency ?? "INR"),
              status: "open",
              issued_at: new Date().toISOString(),
              paid_at: null,
              period_start: null,
              period_end: null,
            });
          }
          sub.pending_plan_id = plan.id;
          sub.billing_interval = body.p_billing_interval;
          sub.status = nextStatus;
          sendJson(200, [
            {
              outcome: "pending_payment_verification",
              status: nextStatus,
              invoice_id: invId,
              invoice_number: invNumber,
              reused_invoice: reused,
            },
          ]);
          return;
        }
        if (fnName === "accept_staff_invite_with_quota") {
          const body = bodyStr ? JSON.parse(bodyStr) : {};
          const invite = db.tables.staff_invites.find(
            (i) => i.token_hash === body.p_token_hash,
          );
          if (!invite) {
            sendJson(200, [
              {
                outcome: "NOT_FOUND",
                status_code: 404,
                message: "Invitation not found or invalid.",
                business_id: null,
                business_name: null,
                business_owner_id: null,
                member_id: null,
                invite_id: null,
                role: null,
                resolved_display_name: null,
              },
            ]);
            return;
          }
          const biz = db.tables.businesses.find((b) => b.id === invite.business_id);
          const settings = db.tables.platform_billing_settings[0];
          if (settings?.enforce_plan_limits && biz) {
            const sub = db.tables.business_subscriptions.find(
              (s) => s.business_id === biz.id,
            );
            const plan =
              db.tables.subscription_plans.find((p) => p.id === sub?.plan_id) ??
              db.tables.subscription_plans.find((p) => p.slug === "starter");
            const seatLimit = (plan?.entitlements as { max_staff_members?: number | null } | undefined)?.max_staff_members ?? null;
            const activeCount = db.tables.business_members.filter(
              (m) => m.business_id === biz.id && m.is_active === true,
            ).length;
            if (seatLimit !== null && activeCount >= seatLimit) {
              sendJson(200, [
                {
                  outcome: "POLICY_VIOLATION",
                  status_code: 403,
                  message: "This business has reached its team seat limit.",
                  business_id: biz.id,
                  business_name: biz.name,
                  business_owner_id: biz.owner_id,
                  member_id: null,
                  invite_id: invite.id,
                  role: invite.role,
                  resolved_display_name: null,
                },
              ]);
              return;
            }
          }
          const existingMember = db.tables.business_members.find(
            (m) => m.business_id === invite.business_id && m.user_id === body.p_user_id,
          );
          const displayName =
            String(body.p_display_name ?? "").trim() ||
            String(body.p_user_email ?? "").split("@")[0] ||
            "Team Member";
          invite.status = "accepted";
          invite.accepted_by = body.p_user_id;
          invite.accepted_at = new Date().toISOString();
          let memberId: string;
          if (existingMember) {
            existingMember.is_active = true;
            existingMember.role = invite.role;
            existingMember.display_name = displayName;
            memberId = String(existingMember.id);
          } else {
            memberId = `member-e2e-${Date.now()}`;
            db.tables.business_members.push({
              id: memberId,
              business_id: invite.business_id,
              user_id: body.p_user_id,
              role: invite.role,
              display_name: displayName,
              is_active: true,
              created_at: new Date().toISOString(),
            });
          }
          sendJson(200, [
            {
              outcome: "ACCEPTED",
              status_code: 200,
              message: "Invitation accepted.",
              business_id: biz?.id ?? invite.business_id,
              business_name: biz?.name ?? "Business",
              business_owner_id: biz?.owner_id ?? null,
              member_id: memberId,
              invite_id: invite.id,
              role: invite.role,
              resolved_display_name: displayName,
            },
          ]);
          return;
        }
        sendJson(200, []);
        return;
      }

      if (url.pathname.startsWith("/rest/v1/")) {
        const table = url.pathname.replace("/rest/v1/", "");
        const rows = db.tables[table] ?? [];

        if (req.method === "POST") {
          const payload = bodyStr ? JSON.parse(bodyStr) : {};
          const items = Array.isArray(payload) ? payload : [payload];
          const inserted = items.map((item, idx) => ({
            id: item.id ?? `${table}-${Date.now()}-${idx}`,
            created_at: item.created_at ?? new Date().toISOString(),
            ...item,
          }));
          if (!db.tables[table]) db.tables[table] = [];
          db.tables[table].push(...inserted);
          const accept = req.headers.accept ?? "";
          if (accept.includes("application/vnd.pgrst.object+json")) {
            sendJson(201, inserted[0]);
          } else {
            sendJson(201, inserted);
          }
          return;
        }

        if (req.method === "PATCH") {
          const patch = bodyStr ? JSON.parse(bodyStr) : {};
          const updated: Array<Record<string, unknown>> = [];
          for (const row of rows) {
            let match = true;
            for (const [k, v] of url.searchParams.entries()) {
              if (["select", "order", "limit"].includes(k)) continue;
              if (!matchesFilter(row, k, v)) match = false;
            }
            if (match) {
              Object.assign(row, patch);
              updated.push(row);
            }
          }
          const accept = req.headers.accept ?? "";
          if (accept.includes("application/vnd.pgrst.object+json")) {
            sendJson(200, updated[0] ?? null);
          } else {
            sendJson(200, updated);
          }
          return;
        }

        let filtered = rows.filter((row) => {
          for (const [k, v] of url.searchParams.entries()) {
            if (["select", "order", "limit", "offset"].includes(k)) continue;
            if (!matchesFilter(row, k, v)) return false;
          }
          return true;
        });

        const orderParam = url.searchParams.get("order");
        if (orderParam) {
          const [col, dir] = orderParam.split(".");
          filtered = [...filtered].sort((a, b) => {
            const av = String(a[col] ?? "");
            const bv = String(b[col] ?? "");
            return dir === "desc" ? bv.localeCompare(av) : av.localeCompare(bv);
          });
        }

        const totalCount = filtered.length;
        const offsetParam = Number(url.searchParams.get("offset") ?? "0");
        const limitParam = Number(url.searchParams.get("limit") ?? "0");
        if (limitParam > 0 || offsetParam > 0) {
          const start = Math.max(0, offsetParam);
          const end = limitParam > 0 ? start + limitParam : undefined;
          filtered = filtered.slice(start, end);
        }

        const selectParam = url.searchParams.get("select");
        const enriched = filtered.map((r) =>
          enrichRow(table, r, db.tables, selectParam),
        );

        const prefer = String(req.headers.prefer ?? "");
        const accept = String(req.headers.accept ?? "");
        const countHeader: Record<string, string> = prefer.includes("count=exact")
          ? { "content-range": `0-${Math.max(0, totalCount - 1)}/${totalCount}` }
          : {};

        if (req.method === "HEAD") {
          res.writeHead(200, {
            "Content-Type": "application/json",
            ...countHeader,
          });
          res.end();
          return;
        }

        if (accept.includes("application/vnd.pgrst.object+json")) {
          if (enriched.length === 0) {
            sendJson(200, null, countHeader);
          } else {
            sendJson(200, enriched[0], countHeader);
          }
          return;
        }

        sendJson(200, enriched, countHeader);
        return;
      }

      sendJson(404, { error: "not_found" });
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === "object");
      resolve({ server, port: addr.port });
    });
  });
}

async function setAuthCookie(context: BrowserContext, tokenKey: string, email: string, userId: string) {
  const sessionObj = {
    access_token: tokenKey,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: `${tokenKey}-refresh`,
    user: {
      id: userId,
      email,
      email_confirmed_at: "2026-12-01T00:00:00.000Z",
    },
  };
  const encoded = `base64-${Buffer.from(JSON.stringify(sessionObj), "utf8").toString("base64url")}`;
  await context.addCookies([
    {
      name: "sb-127-auth-token",
      value: encoded,
      url: BASE_URL,
      httpOnly: false,
      sameSite: "Lax",
    },
  ]);
}

async function guardAgainstExternalSupabase(context: BrowserContext) {
  await context.route("**/*.supabase.co/**", async (route) => {
    await route.abort("failed");
    throw new Error(`External Supabase request blocked in E2E: ${route.request().url()}`);
  });
}

test.describe("Slotwise Comprehensive Staging Readiness E2E Suite", () => {
  let mockServer: http.Server;
  let mockPort = 0;
  let nextProc: ChildProcess;
  let db: ReturnType<typeof makeMockDatabase>;

  test.beforeAll(async () => {
    db = makeMockDatabase();
    const started = await startMockSupabaseServer(db);
    mockServer = started.server;
    mockPort = started.port;

    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "development",
      NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${mockPort}`,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "mock-anon-publishable-key",
      SUPABASE_SECRET_KEY: "mock-secret-role-key-0123456789abcdef",
      CRON_SECRET: "mock-cron-secret-0123456789abcdef",
      NEXT_PUBLIC_APP_URL: BASE_URL,
      RAZORPAY_PAYMENTS_ENABLED: "true",
      RAZORPAY_PARTNER_CLIENT_ID: "mock_client_id",
      RAZORPAY_PARTNER_CLIENT_SECRET: "mock_client_secret",
      RAZORPAY_OAUTH_REDIRECT_URI: `${BASE_URL}/api/v1/payments/oauth/callback`,
      RAZORPAY_OAUTH_STATE_SECRET: "0123456789abcdef0123456789abcdef",
      RAZORPAY_TOKEN_ENCRYPTION_KEY:
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      RAZORPAY_WEBHOOK_SECRET: "mock_webhook_secret_123456",
    };
    delete childEnv.RESEND_API_KEY;
    delete childEnv.RESEND_FROM_EMAIL;

    nextProc = spawn(
      "npx",
      ["next", "dev", "-p", String(E2E_PORT), "-H", "127.0.0.1"],
      {
        cwd: ROOT,
        env: childEnv,
        stdio: "pipe",
      },
    );

    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${BASE_URL}/api/health`);
        if (res.ok) break;
      } catch {
        // waiting for server
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    const health = await fetch(`${BASE_URL}/api/health`);
    assert.equal(health.ok, true, "Isolated E2E dev server failed to start");
  });

  test.afterAll(async () => {
    if (nextProc && !nextProc.killed) {
      nextProc.kill("SIGTERM");
      setTimeout(() => {
        if (nextProc && !nextProc.killed) nextProc.kill("SIGKILL");
      }, 1000).unref();
    }
    if (mockServer) {
      mockServer.closeAllConnections?.();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });

  test("1. Home page, health, auth routes, and unauthenticated protection guards", async ({
    page,
    context,
  }) => {
    await guardAgainstExternalSupabase(context);
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(m.text());
    });
    page.on("pageerror", (e) => pageErrors.push(e.message));

    await page.goto(`${BASE_URL}/`);
    await expect(page.getByText(/Slotwise/i).first()).toBeVisible();
    await expect(page.getByText("Greenleaf Clinic")).toBeVisible();

    const healthRes = await page.request.get(`${BASE_URL}/api/health`);
    expect(healthRes.status()).toBe(200);

    // Unauthenticated API & Cron guards
    const unauthBiz = await page.request.post(`${BASE_URL}/api/v1/businesses`, {
      data: { name: "Test" },
    });
    expect(unauthBiz.status()).toBe(401);

    const unauthCronReminders = await page.request.get(`${BASE_URL}/api/cron/reminders`);
    expect(unauthCronReminders.status()).toBe(401);

    const unauthCronOutbox = await page.request.get(`${BASE_URL}/api/cron/outbox`);
    expect(unauthCronOutbox.status()).toBe(401);

    // Auth UI pages render cleanly without errors
    for (const p of ["/auth/login", "/auth/signup", "/auth/reset"]) {
      await page.goto(`${BASE_URL}${p}`);
      await expect(page.locator("form")).toBeVisible();
    }

    // Draft website & policy pages render cleanly with DRAFT notice
    for (const p of [
      "/about",
      "/contact",
      "/privacy",
      "/terms",
      "/cancellation-policy",
      "/refund-policy",
    ]) {
      const policyRes = await page.goto(`${BASE_URL}${p}`);
      expect(policyRes?.status()).toBe(200);
      await expect(page.getByText(/DRAFT DOCUMENT/i)).toBeVisible();
    }

    // Protected route redirects
    await page.goto(`${BASE_URL}/dashboard`);
    await expect(page).toHaveURL(/\/auth\/login/);

    await page.goto(`${BASE_URL}/admin`);
    await expect(page).toHaveURL(/\/auth\/login/);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("2. Razorpay Checkout.js online payment happy path AND failure/dismiss retry & hold cancel", async ({
    page,
    context,
  }) => {
    await guardAgainstExternalSupabase(context);

    let checkoutCalls = 0;
    let cancelCalls = 0;
    let verifyCalls = 0;
    let razorpayMode: "dismiss" | "fail" | "succeed" = "dismiss";

    await context.route("https://checkout.razorpay.com/v1/checkout.js", async (route) => {
      const script = `
        window.Razorpay = function(options) {
          this.handlers = {};
          this.on = (ev, fn) => { this.handlers[ev] = fn; };
          this.open = () => {
            window.__lastRzpOptions = options;
            const mode = window.__rzpTestMode || "succeed";
            setTimeout(() => {
              if (mode === "dismiss") {
                options.modal && options.modal.ondismiss && options.modal.ondismiss();
              } else if (mode === "fail") {
                if (this.handlers["payment.failed"]) {
                  this.handlers["payment.failed"]({
                    error: { description: "Bank declined card authorization" }
                  });
                }
              } else {
                options.handler({
                  razorpay_payment_id: "pay_e2e_mock_999",
                  razorpay_order_id: options.order_id,
                  razorpay_signature: "sig_e2e_mock_999"
                });
              }
            }, 40);
          };
        };
      `;
      await route.fulfill({ status: 200, contentType: "application/javascript", body: script });
    });

    await context.route("**/api/v1/payments/checkout", async (route) => {
      checkoutCalls += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            checkout: {
              outcome: "checkout_ready",
              appointmentId: "apt-checkout-hold-1",
              paymentOrderId: "po-checkout-hold-1",
              bookingCode: "SW-HOLD-01",
              checkinToken: null,
              providerOrderId: "order_rzp_hold_1",
              publicToken: "rzp_test_pub_e2e",
              expectedAmountSubunits: 50000,
              currency: "INR",
              paymentExpiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
            },
          },
        }),
      });
    });

    await context.route("**/api/v1/payments/cancel", async (route) => {
      cancelCalls += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, data: { released: true } }),
      });
    });

    await context.route("**/api/v1/payments/verify", async (route) => {
      verifyCalls += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            verification: {
              outcome: "verified",
              appointmentId: APT_PAID_ID,
              bookingCode: "SW-PAID-02",
              checkinToken: "chk_e2e_paid_token",
              status: "confirmed",
            },
          },
        }),
      });
    });

    await page.addInitScript(() => {
      const win = window as unknown as { __rzpModeBacking?: string };
      Object.defineProperty(window, "__rzpTestMode", {
        get() {
          return win.__rzpModeBacking ?? "dismiss";
        },
        set(v: string) {
          win.__rzpModeBacking = v;
        },
      });
    });

    await page.goto(`${BASE_URL}/b/greenleaf-clinic`);
    await expect(page.locator("#booking-service")).toBeVisible();
    const paidCard = page.getByRole("listitem").filter({ hasText: "Specialist Consultation" });
    await paidCard.getByRole("button", { name: /Select Service/i }).click();
    await expect(page.locator("#booking-service")).toHaveValue(SERVICE_PAID_ID);
    await page.locator("#booking-date").fill(tomorrowIsoDate());

    const slotBtn = page.locator("button[aria-pressed]").first();
    await expect(slotBtn).toBeVisible();
    await slotBtn.click();
    await page.getByRole("button", { name: /Continue to Your Details/i }).click();

    await expect(page.locator("#cust-name")).toBeVisible();
    await page.locator("#cust-name").fill("Kavya Sharma");
    await page.locator("#cust-email").fill("kavya@example.com");
    await page.locator("#cust-phone").fill("+91 9876500011");
    await page.getByRole("button", { name: /Review Booking Details/i }).click();

    await expect(page.getByText(/Pay Online via Razorpay/i)).toBeVisible();

    // Step 1: Modal dismiss -> preserved form + Retry Payment + Cancel Hold
    await page.evaluate(() => {
      (window as unknown as { __rzpTestMode: string }).__rzpTestMode = "dismiss";
    });
    razorpayMode = "dismiss";
    await page.getByRole("button", { name: /Pay 500\.00 INR & Confirm/i }).click();
    await expect(
      page.getByText(/Checkout was closed before payment completed/i),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /Retry Payment/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Cancel Hold/i })).toBeVisible();
    expect(checkoutCalls).toBe(1);

    // Review view still preserves customer name across interruption
    await expect(page.getByText("Kavya Sharma")).toBeVisible();

    // Step 2: Retry -> should reuse same hold without extra POST /checkout, then fail
    await page.evaluate(() => {
      (window as unknown as { __rzpTestMode: string }).__rzpTestMode = "fail";
    });
    razorpayMode = "fail";
    await page.getByRole("button", { name: /Retry Payment/i }).click();
    await expect(page.getByText(/Bank declined card authorization/i).first()).toBeVisible();
    expect(checkoutCalls).toBe(1);

    // Step 3: Cancel Hold calls /api/v1/payments/cancel
    await page.getByRole("button", { name: /Cancel Hold/i }).click();
    await expect(page.getByText(/Reservation hold released/i)).toBeVisible();
    expect(cancelCalls).toBe(1);

    // Step 4: Successful checkout opens Checkout.js & verifies -> shows Booking Confirmed + pass link
    await page.evaluate(() => {
      (window as unknown as { __rzpTestMode: string }).__rzpTestMode = "succeed";
    });
    razorpayMode = "succeed";
    await page.getByRole("button", { name: /Pay 500\.00 INR & Confirm/i }).click();
    await expect(
      page.getByText("Booking Confirmed", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("SW-PAID-02", { exact: true }).first()).toBeVisible();
    expect(checkoutCalls).toBe(2);
    expect(verifyCalls).toBe(1);
    expect(razorpayMode).toBe("succeed");
  });

  test("3. Free booking path works seamlessly end-to-end", async ({ page, context }) => {
    await guardAgainstExternalSupabase(context);
    await page.goto(`${BASE_URL}/b/greenleaf-clinic`);
    await page.locator("#booking-service").selectOption(SERVICE_FREE_ID);
    await page.locator("#booking-date").fill(tomorrowIsoDate());
    const slotBtn = page.locator("button[aria-pressed]").first();
    await expect(slotBtn).toBeVisible();
    await slotBtn.click();
    await page.getByRole("button", { name: /Continue to Your Details/i }).click();

    await page.locator("#cust-name").fill("Free Booking User");
    await page.locator("#cust-email").fill("freebook@example.com");
    await page.locator("#cust-phone").fill("+91 9876500022");
    await page.getByRole("button", { name: /Review Booking Details/i }).click();
    await expect(page.getByText(/No payment required/i)).toBeVisible();
    await page.getByRole("button", { name: /Confirm Booking/i }).click();
    await expect(
      page.getByText("Booking Confirmed", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("SW-FREE-NEW", { exact: true }).first()).toBeVisible();
  });

  test("4. Dashboard appointments visibility excludes active pending_payment & abandoned unpaid holds", async ({
    page,
    context,
  }) => {
    await guardAgainstExternalSupabase(context);
    await setAuthCookie(context, "token-owner", "owner@greenleaf.example", OWNER_USER_ID);

    await page.goto(`${BASE_URL}/dashboard/${BIZ_ID}/appointments`);
    await expect(
      page.getByRole("table").getByText("Visible Free Customer"),
    ).toBeVisible();
    await expect(
      page.getByRole("table").getByText("Visible Paid Customer"),
    ).toBeVisible();
    await expect(page.getByText("Hidden Pending Hold")).toHaveCount(0);
    await expect(page.getByText("Hidden Abandoned Unpaid")).toHaveCount(0);

    // Owner reschedules "Visible Paid Customer" using the new Reschedule dialog
    const paidRow = page.getByRole("row", { name: /Visible Paid Customer/i });
    await paidRow.getByRole("button", { name: /Reschedule/i }).click();
    await expect(page.locator("#reschedule-date")).toBeVisible();
    await page.locator("#reschedule-date").fill(tomorrowIsoDate());
    const newSlotBtn = page
      .locator('[role="dialog"] button[aria-pressed]')
      .first();
    await expect(newSlotBtn).toBeVisible();
    await newSlotBtn.click();
    await page.getByRole("button", { name: /Confirm Reschedule/i }).click();
    await expect(page.getByText(/Appointment rescheduled/i)).toBeVisible();
  });

  test("5. Owner team & multi-staff invite acceptance flow + Admin oversight + mobile responsive check", async ({
    page,
    context,
  }) => {
    await guardAgainstExternalSupabase(context);

    // Owner opens Team page
    await setAuthCookie(context, "token-owner", "owner@greenleaf.example", OWNER_USER_ID);
    await page.goto(`${BASE_URL}/dashboard/${BIZ_ID}/team`);
    await expect(page.getByText("Dr. Meera Owner").first()).toBeVisible();
    await expect(page.getByText("Arjun Staff").first()).toBeVisible();
    await expect(page.getByText("invitee@greenleaf.example").first()).toBeVisible();

    // Staff cannot access Owner Settings or Team
    await setAuthCookie(context, "token-staff", "staff@greenleaf.example", STAFF_USER_ID);
    const staffInviteRes = await page.request.post(
      `${BASE_URL}/api/v1/businesses/${BIZ_ID}/invites`,
      { data: { email: "other@example.com", role: "staff" } },
    );
    expect(staffInviteRes.status()).toBe(403);

    // Invitee visits /invites/accept?token=... and accepts invite
    await setAuthCookie(
      context,
      "token-invitee",
      "invitee@greenleaf.example",
      INVITEE_USER_ID,
    );
    await page.goto(`${BASE_URL}/invites/accept?token=${INVITE_RAW_TOKEN}`);
    await expect(page.getByText(/Accept Team Invitation/i)).toBeVisible();
    await page.getByRole("button", { name: /Accept Invitation/i }).click();
    await expect(page.getByText(/Welcome to Greenleaf Clinic/i)).toBeVisible();

    // Admin views /admin Payments tab with Refund Attempts & Webhook Events
    // and non-admin/unauthenticated/cross-tenant callers remain rejected (401/403)
    const anonCtx = await page.context().browser()!.newContext();
    const anonAdminPayRes = await anonCtx.request.get(
      `${BASE_URL}/api/v1/admin/payments`,
    );
    expect(anonAdminPayRes.status()).toBe(401);
    const anonReschedRes = await anonCtx.request.post(
      `${BASE_URL}/api/v1/businesses/${BIZ_ID}/appointments/${APT_PAID_ID}/reschedule`,
      { data: { startAt: `${tomorrowIsoDate()}T05:00:00.000Z` } },
    );
    expect(anonReschedRes.status()).toBe(401);
    await anonCtx.close();

    const nonAdminPayRes = await page.request.get(
      `${BASE_URL}/api/v1/admin/payments`,
    );
    expect(nonAdminPayRes.status()).toBe(403);

    const crossTenantReschedRes = await page.request.post(
      `${BASE_URL}/api/v1/businesses/${OTHER_BIZ_ID}/appointments/${APT_PAID_ID}/reschedule`,
      { data: { startAt: `${tomorrowIsoDate()}T05:00:00.000Z` } },
    );
    expect(crossTenantReschedRes.status()).toBe(403);

    await setAuthCookie(context, "token-admin", "admin@slotwise.example", ADMIN_USER_ID);
    const adminPayRes = await page.request.get(
      `${BASE_URL}/api/v1/admin/payments`,
    );
    expect(adminPayRes.status()).toBe(200);
    await page.goto(`${BASE_URL}/admin`);
    await page.getByRole("tab", { name: /Payments/i }).click();
    await expect(page.getByText("evt_e2e_1")).toBeVisible();
    await expect(page.getByText("100.00 INR")).toBeVisible();
    await expect(page.getByText("Refund Failed", { exact: true }).first()).toBeVisible();

    // Mobile responsive layout verification (no horizontal overflow)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE_URL}/b/greenleaf-clinic`);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflow).toBe(false);
  });

  test("6. Pay-at-venue booking flow & cross-tenant access block", async ({
    page,
    context,
  }) => {
    await guardAgainstExternalSupabase(context);

    // USD paid service is outside INR online currencies -> must render Pay at Venue and confirm directly
    await page.goto(`${BASE_URL}/b/greenleaf-clinic`);
    const venueCard = page
      .getByRole("listitem")
      .filter({ hasText: "Executive Wellness Consult" });
    await venueCard.getByRole("button", { name: /Select Service/i }).click();
    await expect(page.locator("#booking-service")).toHaveValue(SERVICE_VENUE_ID);
    await page.locator("#booking-date").fill(tomorrowIsoDate());

    const slotBtn = page.locator("button[aria-pressed]").first();
    await expect(slotBtn).toBeVisible();
    await slotBtn.click();
    await page.getByRole("button", { name: /Continue to Your Details/i }).click();

    await page.locator("#cust-name").fill("Venue Booking Guest");
    await page.locator("#cust-email").fill("venue@example.com");
    await page.locator("#cust-phone").fill("+91 9876500033");
    await page.getByRole("button", { name: /Review Booking Details/i }).click();

    await expect(page.getByText(/Pay at Venue \(120\.00 USD\)/i)).toBeVisible();
    await page.getByRole("button", { name: /Confirm Booking/i }).click();
    await expect(
      page.getByText("Booking Confirmed", { exact: true }),
    ).toBeVisible();

    // Cross-tenant API protection: owner of Greenleaf cannot read another business ID
    await setAuthCookie(context, "token-owner", "owner@greenleaf.example", OWNER_USER_ID);
    const crossTenantRes = await page.request.get(
      `${BASE_URL}/api/v1/businesses/${OTHER_BIZ_ID}/appointments`,
    );
    expect([403, 404]).toContain(crossTenantRes.status());
  });

  test("7. SaaS Pricing page, Owner Billing/Trial/Referral, Admin SaaS & Plan config, and mobile responsiveness", async ({
    page,
    context,
  }) => {
    await guardAgainstExternalSupabase(context);

    // 1. Public /pricing page with provisional pricing disclosure, cycle preference toggle & mobile check
    await page.goto(`${BASE_URL}/pricing`);
    await expect(
      page.getByRole("heading", { name: /Predictable scheduling plans/i }),
    ).toBeVisible();
    await expect(page.getByText(/Pricing To Be Confirmed/i).first()).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Annual preference/i }),
    ).toBeVisible();
    await page.getByRole("button", { name: /Annual preference/i }).click();
    await expect(
      page.getByRole("link", { name: /Request Business Plus/i }),
    ).toHaveAttribute("href", /interval=annual/);

    for (const vp of [
      { width: 390, height: 844 },
      { width: 375, height: 812 },
      { width: 360, height: 800 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(vp);
      const pricingOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      expect(
        pricingOverflow,
        `Unexpected horizontal overflow on /pricing at ${vp.width}x${vp.height}`,
      ).toBe(false);
    }

    // 2. Owner Overview + Billing & Plan management + Trial + Referral code
    await setAuthCookie(context, "token-owner", "owner@greenleaf.example", OWNER_USER_ID);
    await page.goto(`${BASE_URL}/dashboard/${BIZ_ID}`);
    await expect(page.getByText(/Plan:\s*Starter/i)).toBeVisible();
    await expect(page.getByText(/Verified Collected vs\. Refunded/i)).toBeVisible();

    await page.goto(`${BASE_URL}/dashboard/${BIZ_ID}/billing`);
    await expect(page.getByText(/Current Plan:\s*Starter/i)).toBeVisible();
    await page.getByRole("button", { name: /Start 14-Day Pro Trial/i }).click();
    await expect(page.getByText(/Current Plan:\s*Professional/i)).toBeVisible();

    // Paid upgrade creates open invoice while billing gateway disabled
    await page.getByRole("button", { name: /Request Business Plus/i }).click();
    await expect(page.getByRole("cell", { name: /^SW-/ }).first()).toBeVisible();

    // Referral code generation
    await page.getByRole("button", { name: /Generate Referral Code/i }).click();
    await expect(page.getByText(/Referred/i).first()).toBeVisible();

    // 3. Admin SaaS & Plans management
    await setAuthCookie(context, "token-admin", "admin@slotwise.example", ADMIN_USER_ID);
    await page.goto(`${BASE_URL}/admin`);
    await page.getByRole("tab", { name: /SaaS & Plans/i }).click();
    await expect(page.getByText(/MRR \/ ARR/i)).toBeVisible();
    await expect(page.getByText(/Business Subscriptions & Manual Activations/i)).toBeVisible();
  });

  test("8. Staff financial isolation: operational dashboard preserved while payments, subscription, referrals, billing, and revenue charts are blocked", async ({
    page,
    context,
  }) => {
    await guardAgainstExternalSupabase(context);

    // 1. Staff views business overview: operational KPIs & volume trends visible, financial UI/links absent
    await setAuthCookie(context, "token-staff", "staff@greenleaf.example", STAFF_USER_ID);
    await page.goto(`${BASE_URL}/dashboard/${BIZ_ID}`);
    await expect(page.getByText(/Customer Insights/i)).toBeVisible();
    await expect(page.getByText(/Service Popularity/i)).toBeVisible();
    await expect(page.getByText(/6-Month Appointment Volume Trends/i)).toBeVisible();

    await expect(page.getByRole("link", { name: /Billing & Plan/i })).toHaveCount(0);
    await expect(page.getByText(/Verified Collected vs\. Refunded/i)).toHaveCount(0);
    await expect(page.getByText(/Booked Appointment Value/i)).toHaveCount(0);
    await expect(page.getByText(/Booked vs\. Collected Revenue/i)).toHaveCount(0);
    await expect(page.getByText(/Plan:/i)).toHaveCount(0);

    // 2. Staff retains operational access to appointments and services
    await page.goto(`${BASE_URL}/dashboard/${BIZ_ID}/appointments`);
    await expect(
      page.getByRole("table").getByText("Visible Free Customer"),
    ).toBeVisible();
    await page.goto(`${BASE_URL}/dashboard/${BIZ_ID}/services`);
    await expect(page.getByText("Initial Screening").first()).toBeVisible();

    // 3. Staff settings view keeps business config readable without mounting RazorpayPaymentsPanel
    await page.goto(`${BASE_URL}/dashboard/${BIZ_ID}/settings`);
    await expect(page.getByText(/Direct Merchant Payments/i)).toHaveCount(0);

    // 4. Staff navigating directly to /billing is redirected with error=owner_required
    await page.goto(`${BASE_URL}/dashboard/${BIZ_ID}/billing`);
    await expect(page).toHaveURL(
      new RegExp(`/dashboard/${BIZ_ID}\\?error=owner_required`),
    );
    await expect(
      page.getByText(/Business owner permissions are required to perform that action/i),
    ).toBeVisible();

    // 5. Staff direct API calls to owner-only financial endpoints return 403 + private, no-store
    for (const ep of ["payments", "subscription", "referrals"]) {
      const staffApiRes = await page.request.get(
        `${BASE_URL}/api/v1/businesses/${BIZ_ID}/${ep}`,
      );
      expect(staffApiRes.status(), `Staff GET /${ep} must return 403`).toBe(403);
      expect(staffApiRes.headers()["cache-control"]).toBe("private, no-store");

      const crossBizRes = await page.request.get(
        `${BASE_URL}/api/v1/businesses/${OTHER_BIZ_ID}/${ep}`,
      );
      expect(crossBizRes.status(), `Cross-biz GET /${ep} must return 403`).toBe(403);
      expect(crossBizRes.headers()["cache-control"]).toBe("private, no-store");
    }

    // 5b. Staff single-membership /dashboard?plan=professional redirects directly to dashboard without /billing
    await page.goto(`${BASE_URL}/dashboard?plan=professional&interval=annual`);
    await expect(page).toHaveURL(new RegExp(`/dashboard/${BIZ_ID}$`));

    // 5c. Staff cannot invoke owner-only financial mutations and failures return private, no-store
    const staffMutationRes = await page.request.post(
      `${BASE_URL}/api/v1/businesses/${BIZ_ID}/subscription/cancel`,
      { data: { immediate: false } },
    );
    expect(staffMutationRes.status()).toBe(403);
    expect(staffMutationRes.headers()["cache-control"]).toBe("private, no-store");

    // 6. Owner retains full financial API access with private, no-store, billing deep-link, and Settings payment panel
    await setAuthCookie(context, "token-owner", "owner@greenleaf.example", OWNER_USER_ID);
    await page.goto(`${BASE_URL}/dashboard?plan=professional&interval=annual`);
    await expect(page).toHaveURL(
      new RegExp(`/dashboard/${BIZ_ID}/billing\\?plan=professional&interval=annual$`),
    );
    for (const ep of ["payments", "subscription", "referrals"]) {
      const ownerApiRes = await page.request.get(
        `${BASE_URL}/api/v1/businesses/${BIZ_ID}/${ep}`,
      );
      expect(ownerApiRes.status(), `Owner GET /${ep} must return 200`).toBe(200);
      expect(ownerApiRes.headers()["cache-control"]).toBe("private, no-store");
    }

    await page.goto(`${BASE_URL}/dashboard/${BIZ_ID}/settings`);
    await expect(page.getByText(/Direct Merchant Payments/i)).toBeVisible();
  });
});
