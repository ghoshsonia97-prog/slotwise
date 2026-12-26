import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import { expect, test, type BrowserContext } from "@playwright/test";

const ROOT = process.cwd();
const E2E_PORT = 3010;
const BASE_URL = `http://127.0.0.1:${E2E_PORT}`;

const BIZ_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_USER_ID = "22222222-2222-4222-8222-222222222222";
const CUSTOMER_USER_ID = "33333333-3333-4333-8333-333333333333";
const ADMIN_USER_ID = "44444444-4444-4444-8444-444444444444";
const SERVICE_ID = "66666666-6666-4666-8666-666666666661";
const CHECKIN_TOKEN = "a1b2c3d4".repeat(8);

// 1x1 forest green PNG for mock Supabase Storage verification
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP4z8AAAAMBAQAY3Y2wAAAAAElFTkSuQmCC",
  "base64",
);

function startMockServer(baseOriginRef: { origin: string }): Promise<{
  server: http.Server;
  port: number;
}> {
  const futureStart = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
  const futureEnd = new Date(futureStart.getTime() + 30 * 60 * 1000);
  const tomorrow = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

  const users: Record<string, Record<string, unknown>> = {
    "token-customer": {
      id: CUSTOMER_USER_ID,
      email: "customer@slotwise-test.invalid",
      email_confirmed_at: "2026-12-01T00:00:00.000Z",
      app_metadata: { platform_role: "user" },
      user_metadata: { full_name: "Audit Customer" },
    },
    "token-owner": {
      id: OWNER_USER_ID,
      email: "owner@greenleaf.invalid",
      email_confirmed_at: "2026-12-01T00:00:00.000Z",
      app_metadata: { platform_role: "user" },
      user_metadata: { full_name: "Dr. Meera Owner" },
    },
    "token-admin": {
      id: ADMIN_USER_ID,
      email: "admin@slotwise-test.invalid",
      email_confirmed_at: "2026-12-01T00:00:00.000Z",
      app_metadata: { platform_role: "admin" },
      user_metadata: { full_name: "Platform Admin" },
    },
  };

  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c);
      const bodyStr = Buffer.concat(chunks).toString("utf8");

      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Headers": "*",
          "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,HEAD,OPTIONS",
        });
        res.end();
        return;
      }

      if (url.pathname.startsWith("/storage/v1/object/public/")) {
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Content-Length": String(TINY_PNG.length),
          "Access-Control-Allow-Origin": "*",
        });
        res.end(TINY_PNG);
        return;
      }

      const sendJson = (
        status: number,
        payload: unknown,
        extraHeaders: Record<string, string> = {},
      ) => {
        res.writeHead(status, {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Headers": "*",
          ...extraHeaders,
        });
        res.end(req.method === "HEAD" ? undefined : JSON.stringify(payload));
      };

      if (url.pathname === "/auth/v1/user") {
        const tok = (req.headers.authorization ?? "")
          .replace(/^Bearer\s+/i, "")
          .trim();
        const user = users[tok];
        if (!user) {
          sendJson(401, { error: "invalid_token" });
          return;
        }
        sendJson(200, user);
        return;
      }

      const storageLogoUrl = `${baseOriginRef.origin}/storage/v1/object/public/business-logos/greenleaf.png`;
      const businessRow = {
        id: BIZ_ID,
        owner_id: OWNER_USER_ID,
        category_id: "cat-clinic",
        name: "Greenleaf Clinic",
        slug: "greenleaf-clinic",
        description: "Comprehensive outpatient care.",
        logo_url: storageLogoUrl,
        cover_image_url: null,
        brand_color: "#1B4332",
        storefront_tagline: "Trusted Local Healthcare",
        storefront_layout: "classic",
        email: "clinic@greenleaf.invalid",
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
        slot_interval_minutes: 30,
        min_booking_notice_minutes: 0,
        max_booking_advance_days: 30,
        min_booking_notice_hours: 0,
        cancellation_window_hours: 2,
        require_account_for_booking: false,
        auto_confirm_bookings: true,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      };

      const tables: Record<string, Array<Record<string, unknown>>> = {
        categories: [
          {
            id: "cat-clinic",
            slug: "clinic",
            name: "Clinic & Consultation",
            icon: "Stethoscope",
            description: "Medical consultations.",
            default_booking_mode: "slot",
            default_slot_duration: 30,
            is_active: true,
            sort_order: 1,
          },
        ],
        profiles: [
          {
            id: CUSTOMER_USER_ID,
            email: "customer@slotwise-test.invalid",
            full_name: "Audit Customer",
            phone: null,
            role: "customer",
            platform_role: "user",
            email_reminders_enabled: true,
          },
          {
            id: OWNER_USER_ID,
            email: "owner@greenleaf.invalid",
            full_name: "Dr. Meera Owner",
            phone: null,
            role: "business_owner",
            platform_role: "user",
            email_reminders_enabled: true,
          },
          {
            id: ADMIN_USER_ID,
            email: "admin@slotwise-test.invalid",
            full_name: "Platform Admin",
            phone: null,
            role: "customer",
            platform_role: "admin",
            email_reminders_enabled: true,
          },
        ],
        businesses: [businessRow],
        public_businesses: [businessRow],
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
            id: SERVICE_ID,
            business_id: BIZ_ID,
            name: "Initial Consultation",
            description: "30-minute consultation.",
            duration_minutes: 30,
            buffer_before_minutes: 0,
            buffer_after_minutes: 0,
            price: 0,
            currency: "INR",
            mode: "appointment_only",
            is_active: true,
            is_public: true,
            sort_order: 1,
          },
        ],
        business_members: [
          {
            id: "77777777-7777-4777-8777-777777777771",
            business_id: BIZ_ID,
            user_id: OWNER_USER_ID,
            role: "owner",
            display_name: "Dr. Meera Owner",
            job_title: "Director",
            counter_label: "Room 1",
            is_active: true,
            is_accepting_queue: true,
            business: businessRow,
          },
        ],
        public_business_staff: [
          {
            id: "77777777-7777-4777-8777-777777777771",
            business_id: BIZ_ID,
            display_name: "Dr. Meera Owner",
            job_title: "Director",
            counter_label: "Room 1",
            is_accepting_queue: true,
          },
        ],
        appointments: [
          {
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
            business_id: BIZ_ID,
            service_id: SERVICE_ID,
            staff_id: "77777777-7777-4777-8777-777777777771",
            customer_id: CUSTOMER_USER_ID,
            booking_code: "SW-PASS-01",
            checkin_token: CHECKIN_TOKEN,
            customer_name: "Audit Customer",
            customer_email: "customer@slotwise-test.invalid",
            customer_phone: "+91 9000000001",
            service_name_snapshot: "Initial Consultation",
            price_snapshot: 0,
            currency_snapshot: "INR",
            start_at: futureStart.toISOString(),
            end_at: futureEnd.toISOString(),
            status: "confirmed",
            payment_required: false,
            notes: null,
            cancellation_reason: null,
            created_at: "2026-12-20T00:00:00Z",
          },
        ],
        subscription_plans: [
          {
            id: "plan-starter",
            slug: "starter",
            name: "Starter",
            description: "Essential scheduling.",
            monthly_price_subunits: 0,
            annual_price_subunits: 0,
            currency: "INR",
            is_public: true,
            is_active: true,
            is_custom_starting_at: false,
            sort_order: 1,
            features: ["Up to 50 appointments/mo"],
            entitlements: {
              max_monthly_appointments: 50,
              max_staff_members: 1,
              analytics_tier: "basic",
              custom_branding: true,
              automated_reminders: false,
              priority_support: false,
            },
          },
        ],
        business_subscriptions: [
          {
            id: "sub-1",
            business_id: BIZ_ID,
            owner_id: OWNER_USER_ID,
            plan_id: "plan-starter",
            billing_interval: "monthly",
            status: "active",
            cancel_at_period_end: false,
          },
        ],
        platform_billing_settings: [
          {
            id: true,
            default_trial_days: 14,
            grace_period_days: 7,
            enforce_plan_limits: false,
          },
        ],
        audit_logs: [],
        payment_orders: [],
        business_payment_accounts: [],
        payment_refund_attempts: [],
        payment_webhook_events: [],
        subscription_invoices: [],
        business_referrals: [],
        referral_conversions: [],
      };

      if (url.pathname.startsWith("/rest/v1/rpc/")) {
        const fnName = url.pathname.replace("/rest/v1/rpc/", "");
        if (fnName === "check_rate_limit") {
          sendJson(200, [{ allowed: true, current_count: 1, retry_after_seconds: 0 }]);
          return;
        }
        if (fnName === "get_available_slots") {
          sendJson(200, [
            {
              slot_start: `${tomorrow}T04:30:00.000Z`,
              slot_end: `${tomorrow}T05:00:00.000Z`,
              staff_id: "77777777-7777-4777-8777-777777777771",
              staff_name: "Dr. Meera Owner",
            },
          ]);
          return;
        }
        sendJson(200, []);
        return;
      }

      if (url.pathname.startsWith("/rest/v1/")) {
        const table = url.pathname.replace("/rest/v1/", "");
        let rows = [...(tables[table] ?? [])];
        for (const [k, v] of url.searchParams.entries()) {
          if (["select", "order", "limit", "offset", "or"].includes(k)) continue;
          if (v.startsWith("eq.")) {
            const target = v.slice(3);
            rows = rows.filter((r) => String(r[k] ?? "") === target);
          } else if (v.startsWith("in.(")) {
            const list = v.slice(4, -1).split(",");
            rows = rows.filter((r) => list.includes(String(r[k] ?? "")));
          }
        }
        const accept = String(req.headers.accept ?? "");
        const prefer = String(req.headers.prefer ?? "");
        const extra: Record<string, string> = prefer.includes("count=exact")
          ? { "content-range": `0-${Math.max(0, rows.length - 1)}/${rows.length}` }
          : {};
        if (accept.includes("application/vnd.pgrst.object+json")) {
          sendJson(200, rows[0] ?? null, extra);
          return;
        }
        sendJson(200, rows, extra);
        return;
      }

      // Suppress unused warning
      void bodyStr;
      sendJson(404, { error: "not_found" });
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === "object");
      baseOriginRef.origin = `http://127.0.0.1:${addr.port}`;
      resolve({ server, port: addr.port });
    });
  });
}

async function setAuthCookie(
  context: BrowserContext,
  tokenKey: string,
  email: string,
  userId: string,
) {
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

test.describe("Phase 2B Browser CSP & Security Header Regression", () => {
  let mockServer: http.Server;
  let mockPort = 0;
  let nextProc: ChildProcess;

  test.beforeAll(async () => {
    const originRef = { origin: "" };
    const started = await startMockServer(originRef);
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
      RAZORPAY_PAYMENTS_ENABLED: "false",
      SUBSCRIPTION_BILLING_ENABLED: "false",
    };

    nextProc = spawn(
      "npx",
      ["next", "dev", "-p", String(E2E_PORT), "-H", "127.0.0.1"],
      { cwd: ROOT, env: childEnv, stdio: "pipe" },
    );

    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${BASE_URL}/api/health`);
        if (res.ok) break;
      } catch {
        // waiting
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    const health = await fetch(`${BASE_URL}/api/health`);
    assert.equal(health.ok, true, "CSP E2E server failed to start");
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

  test("All 8 routes load with zero CSP violations, COOP/CORP, theme persistence, storefront branding, storage images, and private API caching", async ({
    page,
    context,
  }) => {
    const violations: Array<{ uri: string; blockedURI: string; violatedDirective: string }> = [];
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    await page.addInitScript(() => {
      (window as unknown as { __cspViolations?: unknown[] }).__cspViolations = [];
      document.addEventListener("securitypolicyviolation", (e) => {
        (window as unknown as { __cspViolations: unknown[] }).__cspViolations.push({
          uri: location.pathname,
          blockedURI: e.blockedURI,
          violatedDirective: e.violatedDirective,
        });
      });
    });

    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    async function collectViolations() {
      const pageViolations = await page.evaluate(
        () => (window as unknown as { __cspViolations?: Array<{ uri: string; blockedURI: string; violatedDirective: string }> }).__cspViolations ?? [],
      );
      violations.push(...pageViolations);
    }

    function assertSecurityHeaders(headers: Record<string, string>, label: string) {
      const reportOnly = headers["content-security-policy-report-only"] ?? "";
      expect(reportOnly, `${label} Report-Only CSP`).toContain("default-src 'self'");
      expect(reportOnly, `${label} Report-Only CSP`).toContain(
        `connect-src 'self' http://127.0.0.1:${mockPort}`,
      );
      expect(reportOnly, `${label} Report-Only CSP`).not.toContain("checkout.razorpay.com");
      expect(headers["cross-origin-opener-policy"]).toBe("same-origin-allow-popups");
      expect(headers["cross-origin-resource-policy"]).toBe("same-origin");
      expect(headers["cross-origin-embedder-policy"]).toBeUndefined();
      expect(headers["x-content-type-options"]).toBe("nosniff");
      expect(headers["x-frame-options"]).toBe("DENY");
    }

    // 1. Public routes: /, /auth/login, /auth/signup, /b/greenleaf-clinic, /bookings/[checkinToken]
    const homeRes = await page.goto(`${BASE_URL}/`);
    expect(homeRes?.status()).toBe(200);
    assertSecurityHeaders(homeRes!.headers(), "/");
    await expect(page.getByText("Greenleaf Clinic").first()).toBeVisible();
    await collectViolations();

    // Verify ThemeToggle + THEME_INIT_SCRIPT persistence across reload
    await page.getByRole("button", { name: /Switch to dark theme/i }).click();
    expect(
      await page.evaluate(() => document.documentElement.classList.contains("dark")),
    ).toBe(true);
    await page.reload();
    expect(
      await page.evaluate(() => document.documentElement.classList.contains("dark")),
    ).toBe(true);
    await collectViolations();

    for (const path of ["/auth/login", "/auth/signup"]) {
      const res = await page.goto(`${BASE_URL}${path}`);
      expect(res?.status()).toBe(200);
      assertSecurityHeaders(res!.headers(), path);
      await expect(page.locator("form")).toBeVisible();
      await collectViolations();
    }

    // Storefront with custom brand color & Supabase Storage logo image
    const storefrontRes = await page.goto(`${BASE_URL}/b/greenleaf-clinic`);
    expect(storefrontRes?.status()).toBe(200);
    assertSecurityHeaders(storefrontRes!.headers(), "/b/greenleaf-clinic");
    await expect(page.getByText("Greenleaf Clinic").first()).toBeVisible();
    const brandAccentApplied = await page.evaluate(() => {
      const el = document.querySelector('[style*="--brand-accent"]') as HTMLElement | null;
      return Boolean(el && el.style.getPropertyValue("--brand-accent").toLowerCase() === "#1b4332");
    });
    expect(brandAccentApplied).toBe(true);
    const logoLoaded = await page.evaluate(() => {
      const img = document.querySelector('img[src*="business-logos/greenleaf.png"]') as HTMLImageElement | null;
      return Boolean(img && img.complete && img.naturalWidth > 0);
    });
    expect(logoLoaded).toBe(true);
    await collectViolations();

    // Public availability API preserves public behavior (not forced private, no-store)
    const availRes = await page.request.get(
      `${BASE_URL}/api/v1/businesses/greenleaf-clinic/availability?serviceId=${SERVICE_ID}&date=${new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10)}`,
    );
    expect(availRes.status()).toBe(200);
    expect(availRes.headers()["cache-control"] ?? "").not.toContain("private");

    // Plans API retains no-store and Health API remains public
    const plansRes = await page.request.get(`${BASE_URL}/api/v1/plans`);
    expect(plansRes.status()).toBe(200);
    expect(plansRes.headers()["cache-control"]).toBe("no-store");

    const healthRes = await page.request.get(`${BASE_URL}/api/health`);
    expect(healthRes.status()).toBe(200);
    expect(healthRes.headers()["cache-control"] ?? "").not.toContain("private");

    // Booking pass route (next dev emits no-store on dynamic HTML; private, no-store verified in next start & unit tests)
    const passRes = await page.goto(`${BASE_URL}/bookings/${CHECKIN_TOKEN}`);
    expect(passRes?.status()).toBe(200);
    assertSecurityHeaders(passRes!.headers(), "/bookings/[checkinToken]");
    expect(passRes!.headers()["cache-control"]).toContain("no-store");
    await expect(page.getByText("SW-PASS-01").first()).toBeVisible();
    await collectViolations();

    // Unauthenticated redirects remain intact
    await page.goto(`${BASE_URL}/dashboard`);
    await expect(page).toHaveURL(/\/auth\/login/);
    await collectViolations();

    // 2. Authenticated Customer (/account + /api/v1/me)
    await setAuthCookie(context, "token-customer", "customer@slotwise-test.invalid", CUSTOMER_USER_ID);
    const accountRes = await page.goto(`${BASE_URL}/account`);
    expect(accountRes?.status()).toBe(200);
    assertSecurityHeaders(accountRes!.headers(), "/account");
    expect(accountRes!.headers()["cache-control"]).toContain("no-store");
    expect(accountRes!.headers()["access-control-allow-origin"]).toBeUndefined();
    await collectViolations();

    const meRes = await page.request.get(`${BASE_URL}/api/v1/me`);
    expect(meRes.status()).toBe(200);
    expect(meRes.headers()["cache-control"]).toBe("private, no-store");
    expect(meRes.headers()["access-control-allow-origin"]).toBeUndefined();

    // 3. Authenticated Owner (/dashboard redirects to /dashboard/[businessId] + appointments API)
    await setAuthCookie(context, "token-owner", "owner@greenleaf.invalid", OWNER_USER_ID);
    const dashRes = await page.goto(`${BASE_URL}/dashboard`);
    expect(dashRes?.status()).toBe(200);
    assertSecurityHeaders(dashRes!.headers(), "/dashboard");
    await expect(page).toHaveURL(new RegExp(`/dashboard/${BIZ_ID}`));
    await expect(page.getByText(/Plan:\s*Starter/i)).toBeVisible();
    await collectViolations();

    const bizApptsRes = await page.request.get(
      `${BASE_URL}/api/v1/businesses/${BIZ_ID}/appointments`,
    );
    expect(bizApptsRes.status()).toBe(200);
    expect(bizApptsRes.headers()["cache-control"]).toBe("private, no-store");

    // 4. Authenticated Admin (/admin + /api/v1/admin/payments)
    await setAuthCookie(context, "token-admin", "admin@slotwise-test.invalid", ADMIN_USER_ID);
    const adminRes = await page.goto(`${BASE_URL}/admin`);
    expect(adminRes?.status()).toBe(200);
    assertSecurityHeaders(adminRes!.headers(), "/admin");
    await expect(page.getByText(/Platform Administration/i)).toBeVisible();
    await collectViolations();

    const adminPayRes = await page.request.get(`${BASE_URL}/api/v1/admin/payments`);
    expect(adminPayRes.status()).toBe(200);
    expect(adminPayRes.headers()["cache-control"]).toBe("private, no-store");
    expect(adminPayRes.headers()["access-control-allow-origin"]).toBeUndefined();

    expect(violations).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
