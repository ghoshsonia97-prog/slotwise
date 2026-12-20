import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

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

interface Diagnostics {
  consoleErrors: string[];
  pageErrors: string[];
  requestFailures: string[];
  serverErrors: string[];
  hydrationWarnings: string[];
}

function attachDiagnostics(page: Page, label: string, diag: Diagnostics): void {
  page.on("console", (msg) => {
    const text = msg.text();
    if (
      text.includes("Hydration failed") ||
      text.includes("did not match") ||
      text.includes("Minified React error #418") ||
      text.includes("Minified React error #423") ||
      text.includes("Minified React error #425")
    ) {
      diag.hydrationWarnings.push(`[${label}] ${text}`);
    }
    if (msg.type() === "error") {
      diag.consoleErrors.push(`[${label}] ${text}`);
    }
  });

  page.on("pageerror", (err) => {
    diag.pageErrors.push(`[${label}] ${err.message}`);
  });

  page.on("requestfailed", (req) => {
    // Ignore aborted navigations triggered by fast client redirects
    const errText = req.failure()?.errorText ?? "unknown";
    if (errText.includes("ERR_ABORTED")) return;
    diag.requestFailures.push(`[${label}] ${req.method()} ${req.url()} -> ${errText}`);
  });

  page.on("response", (res) => {
    if (res.status() >= 500) {
      diag.serverErrors.push(`[${label}] ${res.status()} ${res.url()}`);
    }
  });
}

async function saveShot(
  page: Page,
  testInfo: TestInfo,
  shotsDir: string,
  filename: string,
): Promise<void> {
  const fullPath = path.join(shotsDir, filename);
  await page.screenshot({ path: fullPath, fullPage: true, caret: "initial" });
  await testInfo.attach(filename, { path: fullPath, contentType: "image/png" });
}

test.describe("Migration 11 Marketplace Publishing Controls E2E", () => {
  loadLocalEnv();

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey =
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !secretKey) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY in .env.local");
  }

  const admin: SupabaseClient = createClient(supabaseUrl, secretKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const ownerEmail = `pw-owner-${suffix}@example.com`;
  const customerEmail = `pw-customer-${suffix}@example.com`;
  const testPassword = "Slotwise!E2E2026";
  const businessName = `Oak & Harbor Wellness ${suffix}`;
  const businessSlug = `oak-harbor-wellness-${suffix}`;
  const serviceName = "E2E Diagnostic Consultation";

  const shotsDir = path.resolve(process.cwd(), "test-results", "m11-screenshots");

  let ownerUserId = "";
  let customerUserId = "";
  let businessId = "";
  let cedarBefore: {
    id: string;
    name: string;
    slug: string;
    status: string;
    is_published: boolean;
  } | null = null;

  test.beforeAll(async () => {
    fs.mkdirSync(shotsDir, { recursive: true });

    const { data: cedar } = await admin
      .from("businesses")
      .select("id, name, slug, status, is_published")
      .eq("slug", "cedar-and-pear-clinic")
      .single();
    cedarBefore = cedar;

    const { data: category } = await admin
      .from("categories")
      .select("id")
      .eq("is_active", true)
      .order("sort_order", { ascending: true })
      .limit(1)
      .single();
    assert.ok(category?.id, "Active category required for test setup");

    const [ownerRes, custRes] = await Promise.all([
      admin.auth.admin.createUser({
        email: ownerEmail,
        password: testPassword,
        email_confirm: true,
        user_metadata: { full_name: "Olivia Owner" },
      }),
      admin.auth.admin.createUser({
        email: customerEmail,
        password: testPassword,
        email_confirm: true,
        user_metadata: { full_name: "Casey Customer" },
      }),
    ]);

    assert.ok(ownerRes.data.user?.id, `Owner createUser failed: ${ownerRes.error?.message}`);
    assert.ok(custRes.data.user?.id, `Customer createUser failed: ${custRes.error?.message}`);
    ownerUserId = ownerRes.data.user.id;
    customerUserId = custRes.data.user.id;

    // Create verified active business starting UNPUBLISHED (matching post-approval default)
    const { data: biz, error: bizErr } = await admin
      .from("businesses")
      .insert({
        owner_id: ownerUserId,
        category_id: category.id,
        name: businessName,
        slug: businessSlug,
        description: "Verified test clinic created strictly for Playwright Migration 11 E2E verification.",
        phone: "+1 617 555 0144",
        email: ownerEmail,
        address_line1: "450 Beacon Street",
        city: "Boston",
        state: "MA",
        postal_code: "02115",
        country: "US",
        timezone: "UTC",
        status: "active",
        is_published: false,
        auto_confirm_bookings: true,
        approved_at: new Date().toISOString(),
        approved_by: ownerUserId,
      })
      .select("id")
      .single();
    assert.ok(!bizErr && biz?.id, `Temp business insert failed: ${bizErr?.message}`);
    businessId = biz.id;

    // Look up owner membership created by on_business_created trigger
    const { data: ownerMember } = await admin
      .from("business_members")
      .select("id")
      .eq("business_id", businessId)
      .eq("user_id", ownerUserId)
      .single();
    assert.ok(ownerMember?.id, "Owner business_members row required");

    // Seed weekly open hours (all 7 days open 08:00-20:00 UTC) and 1 active bookable service
    const hourRows = Array.from({ length: 7 }, (_, dayOfWeek) => ({
      business_id: businessId,
      day_of_week: dayOfWeek,
      is_closed: false,
      open_time: "08:00:00",
      close_time: "20:00:00",
    }));
    await admin.from("business_hours").insert(hourRows);

    const { data: svc, error: svcErr } = await admin
      .from("services")
      .insert({
        business_id: businessId,
        name: serviceName,
        description: "Initial 30-minute Playwright verification visit.",
        duration_minutes: 30,
        buffer_before_minutes: 0,
        buffer_after_minutes: 0,
        price: 75,
        currency: "USD",
        mode: "appointment_only",
        is_active: true,
      })
      .select("id")
      .single();
    assert.ok(!svcErr && svc?.id, `Temp service insert failed: ${svcErr?.message}`);

    await admin.from("staff_services").insert({
      business_id: businessId,
      staff_id: ownerMember.id,
      service_id: svc.id,
    });
    const schedRows = Array.from({ length: 7 }, (_, dayOfWeek) => ({
      business_id: businessId,
      staff_id: ownerMember.id,
      day_of_week: dayOfWeek,
      start_time: "08:00:00",
      end_time: "20:00:00",
    }));
    await admin.from("staff_schedules").insert(schedRows);
  });

  test.afterAll(async () => {
    await admin
      .from("notification_outbox")
      .delete()
      .ilike("recipient_email", `pw-%-${suffix}@example.com`);

    if (businessId) {
      await admin.from("appointments").delete().eq("business_id", businessId);
      await admin.from("staff_time_off").delete().eq("business_id", businessId);
      await admin.from("staff_schedules").delete().eq("business_id", businessId);
      await admin.from("staff_services").delete().eq("business_id", businessId);
      await admin.from("services").delete().eq("business_id", businessId);
      await admin.from("business_hours").delete().eq("business_id", businessId);
      await admin.from("business_closures").delete().eq("business_id", businessId);
      await admin.from("audit_logs").delete().eq("business_id", businessId);
      await admin.from("notifications").delete().eq("business_id", businessId);
      await admin.from("business_members").delete().eq("business_id", businessId);
      await admin.from("business_secrets").delete().eq("business_id", businessId);
      await admin.from("businesses").delete().eq("id", businessId);
    }

    if (ownerUserId) await admin.auth.admin.deleteUser(ownerUserId);
    if (customerUserId) await admin.auth.admin.deleteUser(customerUserId);

    // Ensure production cedar-and-pear-clinic remained untouched
    if (cedarBefore) {
      const { data: cedarAfter } = await admin
        .from("businesses")
        .select("id, name, slug, status, is_published")
        .eq("id", cedarBefore.id)
        .single();
      assert.deepEqual(cedarAfter, cedarBefore, "Cedar & Pear Clinic must remain untouched");
    }
  });

  test("Owner publishes/unpublishes via UI while customer booking & pass remain intact", async ({
    browser,
  }, testInfo) => {
    const diag: Diagnostics = {
      consoleErrors: [],
      pageErrors: [],
      requestFailures: [],
      serverErrors: [],
      hydrationWarnings: [],
    };

    const ownerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const customerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });

    const ownerPage = await ownerContext.newPage();
    const customerPage = await customerContext.newPage();
    attachDiagnostics(ownerPage, "owner", diag);
    attachDiagnostics(customerPage, "customer", diag);

    try {
      await test.step("Step 3: Sign in as test owner through /auth/login UI", async () => {
        await ownerPage.goto("/auth/login");
        await ownerPage.locator("#login-email").fill(ownerEmail);
        await ownerPage.locator("#login-password").fill(testPassword);
        await ownerPage.getByRole("button", { name: "Sign in" }).click();
        await ownerPage.waitForURL("**/account");
        await expect(ownerPage.getByText(businessName)).toBeVisible();
        await saveShot(ownerPage, testInfo, shotsDir, "01-owner-signed-in.png");
      });

      await test.step("Steps 4 & 5: Open Business Settings and verify initially unpublished", async () => {
        await ownerPage.goto(`/dashboard/${businessId}/settings`);
        await expect(
          ownerPage.getByText("Marketplace & Storefront Visibility"),
        ).toBeVisible();

        const publishCheckbox = ownerPage.locator("#settings-is-published");
        await expect(publishCheckbox).toBeVisible();
        await expect(publishCheckbox).not.toBeChecked();
        await expect(ownerPage.getByText("Unpublished (hidden)")).toBeVisible();
        await expect(
          ownerPage.getByText("Storefront is unpublished — hidden from the marketplace"),
        ).toBeVisible();
        await saveShot(ownerPage, testInfo, shotsDir, "02-settings-initially-unpublished.png");

        // Confirm business does not appear on public marketplace prior to publish
        await customerPage.goto("/#directory");
        await expect(customerPage.getByText(businessName)).toHaveCount(0);
      });

      await test.step("Step 6: Publish business via actual UI toggle and Save Visibility button", async () => {
        const publishCheckbox = ownerPage.locator("#settings-is-published");
        await publishCheckbox.check();
        await expect(publishCheckbox).toBeChecked();
        await expect(ownerPage.getByText("Unsaved visibility change")).toBeVisible();
        await ownerPage.getByRole("button", { name: "Save Visibility" }).click();

        await expect(ownerPage.getByText("Live on marketplace")).toBeVisible();
        await ownerPage.reload();
        await expect(ownerPage.locator("#settings-is-published")).toBeChecked();
        await expect(ownerPage.getByText("Live on marketplace")).toBeVisible();
        await saveShot(ownerPage, testInfo, shotsDir, "03-settings-published.png");
      });

      await test.step("Step 7: Open public marketplace and verify published business appears", async () => {
        await customerPage.goto("/");
        await customerPage.reload();
        await customerPage.locator("#directory").scrollIntoViewIfNeeded();
        await expect(customerPage.getByText(businessName)).toBeVisible();
        if (cedarBefore) {
          await expect(customerPage.getByText(cedarBefore.name)).toBeVisible();
        }
        await saveShot(customerPage, testInfo, shotsDir, "04-marketplace-published.png");
      });

      let bookingCode = "";
      let bookingPassHref = "";

      await test.step("Step 8: Open storefront, verify business details, and book via UI as customer", async () => {
        await customerPage.goto("/auth/login");
        await customerPage.locator("#login-email").fill(customerEmail);
        await customerPage.locator("#login-password").fill(testPassword);
        await customerPage.getByRole("button", { name: "Sign in" }).click();
        await customerPage.waitForURL("**/account");

        await customerPage.goto(`/b/${businessSlug}`);
        await expect(
          customerPage.getByRole("heading", { name: businessName }),
        ).toBeVisible();
        await expect(customerPage.getByText("450 Beacon Street")).toBeVisible();
        await expect(customerPage.getByText(serviceName).first()).toBeVisible();
        await saveShot(customerPage, testInfo, shotsDir, "05-storefront-published.png");

        const tomorrowIso = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
        await customerPage.locator("#booking-date").fill(tomorrowIso);
        const slotButton = customerPage.locator("button[aria-pressed]").first();
        await expect(slotButton).toBeVisible();
        await slotButton.click();
        await customerPage
          .getByRole("button", { name: "Continue to Your Details" })
          .click();
        await customerPage.locator("#cust-phone").fill("+1 617 555 0188");
        await customerPage
          .getByRole("button", { name: "Review Booking Details" })
          .click();
        await customerPage.getByRole("button", { name: "Confirm Booking" }).click();

        const viewPassLink = customerPage.getByRole("link", {
          name: "View Booking Pass",
        });
        await expect(viewPassLink).toBeVisible();
        const refCodeMatch = (await customerPage.locator("body").innerText()).match(
          /SW-[A-Z0-9]{6}/,
        );
        assert.ok(refCodeMatch?.[0], "Expected SW-XXXXXX booking reference code");
        bookingCode = refCodeMatch[0];
        const href = await viewPassLink.getAttribute("href");
        assert.ok(href, "Expected Booking Pass href");
        bookingPassHref = href;
        await saveShot(customerPage, testInfo, shotsDir, "06-customer-booking-confirmed.png");
      });

      await test.step("Step 9: Unpublish business via actual UI toggle and Save Visibility button", async () => {
        await ownerPage.goto(`/dashboard/${businessId}/settings`);
        const unpublishCheckbox = ownerPage.locator("#settings-is-published");
        await expect(unpublishCheckbox).toBeChecked();
        await unpublishCheckbox.uncheck();
        await expect(unpublishCheckbox).not.toBeChecked();
        await ownerPage.getByRole("button", { name: "Save Visibility" }).click();

        await expect(ownerPage.getByText("Unpublished (hidden)")).toBeVisible();
        await ownerPage.reload();
        await expect(ownerPage.locator("#settings-is-published")).not.toBeChecked();
        await expect(ownerPage.getByText("Unpublished (hidden)")).toBeVisible();
        await saveShot(ownerPage, testInfo, shotsDir, "07-settings-unpublished.png");
      });

      await test.step("Step 10: Verify marketplace disappears and storefront shows not-found behavior", async () => {
        await customerPage.goto("/#directory");
        await expect(customerPage.getByText(businessName)).toHaveCount(0);
        await saveShot(customerPage, testInfo, shotsDir, "08-marketplace-unpublished.png");

        await customerPage.goto(`/b/${businessSlug}`);
        await expect(customerPage.getByRole("heading", { name: businessName })).toHaveCount(
          0,
        );
        await expect(customerPage.getByText(/404|could not be found/i).first()).toBeVisible();
        await saveShot(
          customerPage,
          testInfo,
          shotsDir,
          "09-storefront-unpublished-not-found.png",
        );
      });

      await test.step("Step 11: Customer still sees existing appointment in My Account", async () => {
        await customerPage.goto("/account");
        await expect(customerPage.getByText(bookingCode)).toBeVisible();
        await expect(customerPage.getByText(serviceName).first()).toBeVisible();
        await expect(customerPage.getByText(businessName).first()).toBeVisible();
        await saveShot(customerPage, testInfo, shotsDir, "10-customer-account-appointment.png");
      });

      await test.step("Step 12: Booking Pass remains accessible", async () => {
        await customerPage.goto(bookingPassHref);
        await expect(customerPage.getByText("Appointment Pass")).toBeVisible();
        await expect(customerPage.getByText(bookingCode)).toBeVisible();
        await expect(customerPage.getByText(serviceName)).toBeVisible();
        await expect(customerPage.getByText(businessName)).toBeVisible();
        await saveShot(customerPage, testInfo, shotsDir, "11-booking-pass-accessible.png");
      });

      await test.step("Step 13: Assert zero console errors, page errors, network failures, or hydration warnings", async () => {
        expect(diag.hydrationWarnings, "Hydration warnings detected").toEqual([]);
        expect(diag.consoleErrors, "Browser console errors detected").toEqual([]);
        expect(diag.pageErrors, "Uncaught page errors detected").toEqual([]);
        expect(diag.requestFailures, "Failed network requests detected").toEqual([]);
        expect(diag.serverErrors, "HTTP 5xx server errors detected").toEqual([]);
      });
    } finally {
      await ownerContext.close();
      await customerContext.close();
    }
  });
});
