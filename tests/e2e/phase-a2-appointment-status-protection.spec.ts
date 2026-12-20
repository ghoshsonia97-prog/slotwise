import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, test } from "@playwright/test";

function loadLocalEnv(): void {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

/**
 * Post-deployment regression suite for Phase A2
 * (supabase/migrations/20261213105131_enforce_appointment_status_protection.sql).
 * Run ONLY after applying Migration 12 to a target test/staging Supabase instance.
 */
test.describe("Phase A2 Database-Level Appointment Status Protection", () => {
  loadLocalEnv();

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const secretKey =
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !publishableKey || !secretKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL, publishable key, or SUPABASE_SECRET_KEY in .env.local",
    );
  }

  const admin: SupabaseClient = createClient(supabaseUrl, secretKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const ownerEmail = `pw-a2-owner-${suffix}@example.com`;
  const customerEmail = `pw-a2-customer-${suffix}@example.com`;
  const testPassword = "Slotwise!E2E2026";

  let ownerUserId = "";
  let customerUserId = "";
  let businessId = "";
  let staffId = "";
  let freeServiceId = "";
  let ownerClient: SupabaseClient;

  function futureIsoDayOffset(daysAhead: number, hourUtc: number): string {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + daysAhead);
    d.setUTCHours(hourUtc, 0, 0, 0);
    return d.toISOString();
  }

  test.beforeAll(async () => {
    const { data: category } = await admin
      .from("categories")
      .select("id")
      .eq("is_active", true)
      .order("sort_order", { ascending: true })
      .limit(1)
      .single();
    assert.ok(category?.id, "Active category required");

    const [ownerRes, custRes] = await Promise.all([
      admin.auth.admin.createUser({
        email: ownerEmail,
        password: testPassword,
        email_confirm: true,
        user_metadata: { full_name: "A2 Owner" },
      }),
      admin.auth.admin.createUser({
        email: customerEmail,
        password: testPassword,
        email_confirm: true,
        user_metadata: { full_name: "A2 Customer" },
      }),
    ]);
    ownerUserId = ownerRes.data.user!.id;
    customerUserId = custRes.data.user!.id;

    const { data: biz, error: bizErr } = await admin
      .from("businesses")
      .insert({
        owner_id: ownerUserId,
        category_id: category.id,
        name: `A2 Guard Clinic ${suffix}`,
        slug: `a2-guard-clinic-${suffix}`,
        timezone: "UTC",
        status: "active",
        is_published: true,
        auto_confirm_bookings: false,
        approved_at: new Date().toISOString(),
        approved_by: ownerUserId,
      })
      .select("id")
      .single();
    assert.ok(!bizErr && biz?.id, `Business create failed: ${bizErr?.message}`);
    businessId = biz.id;

    const { data: member } = await admin
      .from("business_members")
      .select("id")
      .eq("business_id", businessId)
      .eq("user_id", ownerUserId)
      .single();
    staffId = member!.id;

    await admin.from("business_hours").insert(
      Array.from({ length: 7 }, (_, dayOfWeek) => ({
        business_id: businessId,
        day_of_week: dayOfWeek,
        is_closed: false,
        open_time: "08:00:00",
        close_time: "20:00:00",
      })),
    );

    const { data: svc } = await admin
      .from("services")
      .insert({
        business_id: businessId,
        name: "A2 Consultation",
        duration_minutes: 30,
        price: 0,
        currency: "INR",
        mode: "appointment_only",
        is_active: true,
      })
      .select("id")
      .single();
    freeServiceId = svc!.id;

    await admin.from("staff_services").insert({
      business_id: businessId,
      staff_id: staffId,
      service_id: freeServiceId,
    });
    await admin.from("staff_schedules").insert(
      Array.from({ length: 7 }, (_, dayOfWeek) => ({
        business_id: businessId,
        staff_id: staffId,
        day_of_week: dayOfWeek,
        start_time: "08:00:00",
        end_time: "20:00:00",
      })),
    );

    ownerClient = createClient(supabaseUrl, publishableKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { error: signInErr } = await ownerClient.auth.signInWithPassword({
      email: ownerEmail,
      password: testPassword,
    });
    assert.ok(!signInErr, `Owner sign-in failed: ${signInErr?.message}`);
  });

  test.afterAll(async () => {
    await admin
      .from("notification_outbox")
      .delete()
      .ilike("recipient_email", `pw-a2-%-${suffix}@example.com`);
    if (businessId) {
      await admin.from("appointments").delete().eq("business_id", businessId);
      await admin.from("staff_schedules").delete().eq("business_id", businessId);
      await admin.from("staff_services").delete().eq("business_id", businessId);
      await admin.from("services").delete().eq("business_id", businessId);
      await admin.from("business_hours").delete().eq("business_id", businessId);
      await admin.from("audit_logs").delete().eq("business_id", businessId);
      await admin.from("notifications").delete().eq("business_id", businessId);
      await admin.from("business_members").delete().eq("business_id", businessId);
      await admin.from("business_secrets").delete().eq("business_id", businessId);
      await admin.from("businesses").delete().eq("id", businessId);
    }
    if (ownerUserId) await admin.auth.admin.deleteUser(ownerUserId);
    if (customerUserId) await admin.auth.admin.deleteUser(customerUserId);
  });

  test("denies direct INSERT, immutable field tampering, cancelled_by spoofing, and premature timestamps", async () => {
    const startAt = futureIsoDayOffset(3, 10);
    const endAt = futureIsoDayOffset(3, 11);

    const { error: insertErr } = await ownerClient.from("appointments").insert({
      business_id: businessId,
      service_id: freeServiceId,
      staff_id: staffId,
      customer_id: customerUserId,
      customer_name: "Forged",
      customer_email: customerEmail,
      service_name_snapshot: "Forged",
      price_snapshot: 0,
      currency_snapshot: "INR",
      start_at: startAt,
      end_at: endAt,
      blocked_start_at: startAt,
      blocked_end_at: endAt,
      status: "confirmed",
      booking_code: "SW-FORGE",
    });
    assert.ok(insertErr, "Direct authenticated INSERT must be rejected");

    const { data: apt, error: rpcErr } = await admin.rpc("book_appointment", {
      p_business_id: businessId,
      p_service_id: freeServiceId,
      p_staff_id: staffId,
      p_customer_id: customerUserId,
      p_customer_name: "A2 Customer",
      p_customer_email: customerEmail,
      p_customer_phone: "+919999999999",
      p_start_at: futureIsoDayOffset(3, 11),
      p_notes: "Initial notes",
    });
    assert.ok(!rpcErr && apt?.id, `book_appointment failed: ${rpcErr?.message}`);

    const immutableAttempts: Array<[string, Record<string, unknown>]> = [
      ["price_snapshot", { price_snapshot: 999 }],
      ["checkin_token", { checkin_token: "forged-token-123" }],
      ["staff_id", { staff_id: customerUserId }],
      ["start_at", { start_at: futureIsoDayOffset(3, 12) }],
      ["booking_code", { booking_code: "SW-999999" }],
      ["created_at", { created_at: futureIsoDayOffset(1, 9) }],
    ];
    for (const [label, patch] of immutableAttempts) {
      const { error } = await ownerClient
        .from("appointments")
        .update(patch)
        .eq("id", apt.id);
      assert.ok(error, `Immutable ${label} mutation must fail`);
    }

    // Lifecycle timestamps cannot be forged without the matching status transition
    const { error: badCheckinTsErr } = await ownerClient
      .from("appointments")
      .update({ checked_in_at: new Date().toISOString() })
      .eq("id", apt.id);
    assert.ok(badCheckinTsErr, "Setting checked_in_at without checked_in transition must fail");

    const { error: badCompletedTsErr } = await ownerClient
      .from("appointments")
      .update({ status: "confirmed", completed_at: new Date().toISOString() })
      .eq("id", apt.id);
    assert.ok(badCompletedTsErr, "Setting completed_at during confirmed transition must fail");

    // Cancelled_by spoofing must be rejected
    const { error: spoofErr } = await ownerClient
      .from("appointments")
      .update({
        status: "cancelled",
        cancelled_at: new Date().toISOString(),
        cancelled_by: customerUserId,
      })
      .eq("id", apt.id);
    assert.ok(spoofErr, "Spoofing cancelled_by to another user must fail");
  });

  test("enforces complete transition matrix, note edits, suspended business lock, and terminal immutability", async () => {
    const { data: apt } = await admin.rpc("book_appointment", {
      p_business_id: businessId,
      p_service_id: freeServiceId,
      p_staff_id: staffId,
      p_customer_id: customerUserId,
      p_customer_name: "A2 Customer",
      p_customer_email: customerEmail,
      p_customer_phone: "+919999999999",
      p_start_at: futureIsoDayOffset(4, 12),
    });
    assert.equal(apt?.status, "pending");

    // Valid notes update on active appointment
    const { error: noteOkErr } = await ownerClient
      .from("appointments")
      .update({ notes: "Customer requested morning slot" })
      .eq("id", apt!.id);
    assert.ok(!noteOkErr, `Valid notes update failed: ${noteOkErr?.message}`);

    // Invalid skip: pending -> completed
    const { error: skipErr } = await ownerClient
      .from("appointments")
      .update({ status: "completed", completed_at: new Date().toISOString() })
      .eq("id", apt!.id);
    assert.ok(skipErr, "pending -> completed must be rejected");

    // pending -> confirmed
    const { error: confirmErr } = await ownerClient
      .from("appointments")
      .update({ status: "confirmed" })
      .eq("id", apt!.id);
    assert.ok(!confirmErr, `pending -> confirmed failed: ${confirmErr?.message}`);

    // Invalid backward transition: confirmed -> pending
    const { error: backToPendingErr } = await ownerClient
      .from("appointments")
      .update({ status: "pending" })
      .eq("id", apt!.id);
    assert.ok(backToPendingErr, "confirmed -> pending must be rejected");

    // confirmed -> checked_in
    const { error: checkinErr } = await ownerClient
      .from("appointments")
      .update({ status: "checked_in", checked_in_at: new Date().toISOString() })
      .eq("id", apt!.id);
    assert.ok(!checkinErr, `confirmed -> checked_in failed: ${checkinErr?.message}`);

    // Invalid: checked_in -> no_show
    const { error: checkinNoShowErr } = await ownerClient
      .from("appointments")
      .update({ status: "no_show" })
      .eq("id", apt!.id);
    assert.ok(checkinNoShowErr, "checked_in -> no_show must be rejected");

    // checked_in -> in_progress
    const { error: startErr } = await ownerClient
      .from("appointments")
      .update({ status: "in_progress", started_at: new Date().toISOString() })
      .eq("id", apt!.id);
    assert.ok(!startErr, `checked_in -> in_progress failed: ${startErr?.message}`);

    // Invalid: in_progress -> no_show
    const { error: inProgressNoShowErr } = await ownerClient
      .from("appointments")
      .update({ status: "no_show" })
      .eq("id", apt!.id);
    assert.ok(inProgressNoShowErr, "in_progress -> no_show must be rejected");

    // in_progress -> completed
    const { error: completeErr } = await ownerClient
      .from("appointments")
      .update({ status: "completed", completed_at: new Date().toISOString() })
      .eq("id", apt!.id);
    assert.ok(!completeErr, `in_progress -> completed failed: ${completeErr?.message}`);

    // Part A: Terminal appointments cannot be modified at all (neither status nor same-status notes/timestamps)
    const { error: terminalStatusErr } = await ownerClient
      .from("appointments")
      .update({ status: "cancelled" })
      .eq("id", apt!.id);
    assert.ok(terminalStatusErr, "completed -> cancelled must fail");

    const { error: terminalNoteErr } = await ownerClient
      .from("appointments")
      .update({ notes: "Edited after completion" })
      .eq("id", apt!.id);
    assert.ok(terminalNoteErr, "Same-status notes edit on terminal completed appointment must fail");

    // Verify no_show & suspended business checks
    const { data: noShowApt } = await admin.rpc("book_appointment", {
      p_business_id: businessId,
      p_service_id: freeServiceId,
      p_staff_id: staffId,
      p_customer_id: customerUserId,
      p_customer_name: "A2 Customer",
      p_customer_email: customerEmail,
      p_customer_phone: "+919999999999",
      p_start_at: futureIsoDayOffset(4, 15),
    });
    const { error: noShowErr } = await ownerClient
      .from("appointments")
      .update({ status: "no_show" })
      .eq("id", noShowApt!.id);
    assert.ok(!noShowErr, `pending -> no_show failed: ${noShowErr?.message}`);
    const { error: terminalNoShowNoteErr } = await ownerClient
      .from("appointments")
      .update({ notes: "Late edit" })
      .eq("id", noShowApt!.id);
    assert.ok(terminalNoShowNoteErr, "Same-status edit on terminal no_show must fail");

    // Suspended business blocks both status transitions AND notes updates while service_role RPCs keep working
    const { data: apt2 } = await admin.rpc("book_appointment", {
      p_business_id: businessId,
      p_service_id: freeServiceId,
      p_staff_id: staffId,
      p_customer_id: customerUserId,
      p_customer_name: "A2 Customer",
      p_customer_email: customerEmail,
      p_customer_phone: "+919999999999",
      p_start_at: futureIsoDayOffset(5, 13),
    });
    const { error: reschedErr } = await admin.rpc("reschedule_appointment", {
      p_appointment_id: apt2!.id,
      p_new_start_at: futureIsoDayOffset(5, 14),
      p_new_staff_id: staffId,
    });
    assert.ok(!reschedErr, `reschedule_appointment failed: ${reschedErr?.message}`);

    await admin.from("businesses").update({ status: "suspended" }).eq("id", businessId);
    const { error: suspendedNoteErr } = await ownerClient
      .from("appointments")
      .update({ notes: "Attempted while suspended" })
      .eq("id", apt2!.id);
    assert.ok(suspendedNoteErr, "Notes update on suspended business must fail");

    const { error: suspendedStatusErr } = await ownerClient
      .from("appointments")
      .update({ status: "confirmed" })
      .eq("id", apt2!.id);
    assert.ok(suspendedStatusErr, "Status update on suspended business must fail");

    await admin
      .from("businesses")
      .update({ status: "active", is_published: true })
      .eq("id", businessId);
    const { error: cancelOkErr } = await ownerClient
      .from("appointments")
      .update({
        status: "cancelled",
        cancelled_at: new Date().toISOString(),
        cancelled_by: ownerUserId,
        cancellation_reason: "Declined in test",
      })
      .eq("id", apt2!.id);
    assert.ok(!cancelOkErr, `Cancel on reactivated business failed: ${cancelOkErr?.message}`);

    const { error: terminalCancelEditErr } = await ownerClient
      .from("appointments")
      .update({ cancellation_reason: "Altered reason" })
      .eq("id", apt2!.id);
    assert.ok(terminalCancelEditErr, "Same-status edit on terminal cancelled row must fail");
  });

  test("rejects concurrent Next.js API calls and unconditional DB updates without duplicate audit/outbox", async ({
    browser,
  }) => {
    // 1. Concurrent Next.js PATCH /api/v1/businesses/[businessId]/appointments/[id]/status requests
    const { data: apiApt } = await admin.rpc("book_appointment", {
      p_business_id: businessId,
      p_service_id: freeServiceId,
      p_staff_id: staffId,
      p_customer_id: customerUserId,
      p_customer_name: "A2 API Race",
      p_customer_email: customerEmail,
      p_customer_phone: "+919999999999",
      p_start_at: futureIsoDayOffset(6, 15),
    });
    await ownerClient
      .from("appointments")
      .update({ status: "confirmed" })
      .eq("id", apiApt!.id);

    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    try {
      await page.goto("/auth/login");
      await page.locator("#login-email").fill(ownerEmail);
      await page.locator("#login-password").fill(testPassword);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.waitForURL("**/account");

      const statusEndpoint = `/api/v1/businesses/${businessId}/appointments/${apiApt!.id}/status`;
      const [resCancel, resComplete] = await Promise.all([
        ctx.request.patch(statusEndpoint, {
          data: { status: "cancelled", cancellationReason: "Concurrent API cancel" },
        }),
        ctx.request.patch(statusEndpoint, {
          data: { status: "completed" },
        }),
      ]);

      const httpCodes = [resCancel.status(), resComplete.status()].sort((a, b) => a - b);
      assert.deepEqual(
        httpCodes,
        [200, 409],
        `Expected [200, 409] for concurrent API transitions, got ${JSON.stringify(httpCodes)}`,
      );

      // Exactly one audit_logs entry for the winning status transition
      const { data: auditRows } = await admin
        .from("audit_logs")
        .select("id, action, metadata")
        .eq("business_id", businessId)
        .eq("target_id", apiApt!.id)
        .eq("action", "appointment.status_updated");
      assert.equal(auditRows?.length, 1, "Expected exactly 1 audit_logs entry");

      // No duplicate notification_outbox rows
      const { data: outboxRows } = await admin
        .from("notification_outbox")
        .select("id, idempotency_key")
        .in("idempotency_key", [
          `booking_created:${apiApt!.id}`,
          `booking_cancelled:${apiApt!.id}`,
          `owner_booking_cancelled:${apiApt!.id}`,
        ]);
      const keys = (outboxRows ?? []).map((r) => r.idempotency_key);
      assert.equal(keys.length, new Set(keys).size, "Outbox must contain no duplicate keys");
      if (resCancel.status() === 200) {
        expect(keys).toContain(`booking_cancelled:${apiApt!.id}`);
      } else {
        expect(keys).not.toContain(`booking_cancelled:${apiApt!.id}`);
      }
    } finally {
      await ctx.close();
    }

    // 2. Concurrent unconditional DB updates (trigger-level lock & rejection)
    const { data: dbApt } = await admin.rpc("book_appointment", {
      p_business_id: businessId,
      p_service_id: freeServiceId,
      p_staff_id: staffId,
      p_customer_id: customerUserId,
      p_customer_name: "A2 DB Race",
      p_customer_email: customerEmail,
      p_customer_phone: "+919999999999",
      p_start_at: futureIsoDayOffset(7, 15),
    });
    await ownerClient
      .from("appointments")
      .update({ status: "confirmed" })
      .eq("id", dbApt!.id);

    const [dbCancel, dbComplete] = await Promise.all([
      ownerClient
        .from("appointments")
        .update({
          status: "cancelled",
          cancelled_at: new Date().toISOString(),
          cancelled_by: ownerUserId,
        })
        .eq("id", dbApt!.id)
        .select("status")
        .maybeSingle(),
      ownerClient
        .from("appointments")
        .update({
          status: "completed",
          completed_at: new Date().toISOString(),
        })
        .eq("id", dbApt!.id)
        .select("status")
        .maybeSingle(),
    ]);

    const succeededCount = [dbCancel, dbComplete].filter((r) => !r.error && r.data).length;
    const failedCount = [dbCancel, dbComplete].filter((r) => Boolean(r.error)).length;
    assert.equal(succeededCount, 1, "Strictly 1 unconditional DB update must win");
    assert.equal(failedCount, 1, "Losing unconditional DB update must be rejected by trigger");
  });
});
