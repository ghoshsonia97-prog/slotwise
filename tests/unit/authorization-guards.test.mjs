import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const ROOT = process.cwd();

const BIZ_ID = "d29a5794-0e48-4aec-b0df-f491155409f0";

function loadTsModule(relPath, mocks = {}) {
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

  const mod = { exports: {} };
  const customRequire = (spec) => {
    if (Object.prototype.hasOwnProperty.call(mocks, spec)) {
      return mocks[spec];
    }
    if (spec.startsWith("@/")) {
      const targetRel = `src/${spec.slice(2)}.ts`;
      if (Object.prototype.hasOwnProperty.call(mocks, targetRel)) {
        return mocks[targetRel];
      }
      if (fs.existsSync(path.join(ROOT, targetRel))) {
        return loadTsModule(targetRel, mocks);
      }
    }
    return nodeRequire(spec);
  };
  const fn = new Function("require", "module", "exports", transpiled);
  fn(customRequire, mod, mod.exports);
  return mod.exports;
}

class MockNextResponse {
  constructor(body, init = {}) {
    this.status = init.status ?? 200;
    this.body = body;
    this.headers = new Headers(init.headers);
  }

  static json(body, init = {}) {
    return new MockNextResponse(body, {
      status: init.status ?? 200,
      headers: init.headers,
    });
  }
}

class RedirectSignal extends Error {
  constructor(url) {
    super(`REDIRECT:${url}`);
    this.url = url;
  }
}

const apiResponse = loadTsModule("src/lib/api-response.ts", {
  "next/server": { NextResponse: MockNextResponse },
});

function buildGuardsSubject({
  user = null,
  membership = null,
  business = {
    id: BIZ_ID,
    owner_id: "owner-1",
    name: "Audit Clinic",
    slug: "audit-clinic",
    status: "active",
    is_published: true,
    timezone: "Asia/Kolkata",
  },
}) {
  const membershipsForGetServerAuth = membership
    ? [{ ...membership, business }]
    : [];

  const supabase = {
    auth: {
      getUser: async () =>
        user
          ? { data: { user }, error: null }
          : { data: { user: null }, error: { message: "No session" } },
    },
    from(table) {
      const chain = {
        select() {
          return chain;
        },
        eq() {
          return chain;
        },
        order() {
          if (table === "business_members") {
            return Promise.resolve({ data: membershipsForGetServerAuth, error: null });
          }
          return chain;
        },
        maybeSingle: async () => {
          if (table === "profiles") {
            return { data: user ? { id: user.id, full_name: "Test" } : null, error: null };
          }
          if (table === "business_members") {
            return { data: membership, error: null };
          }
          if (table === "businesses") {
            return { data: business, error: null };
          }
          return { data: null, error: null };
        },
      };
      return chain;
    },
  };

  return loadTsModule("src/lib/auth/guards.ts", {
    "next/navigation": {
      redirect: (url) => {
        throw new RedirectSignal(url);
      },
    },
    "next/server": { NextResponse: MockNextResponse },
    "@/lib/api-response": apiResponse,
    "@/lib/supabase/server": {
      createSupabaseServerClient: async () => supabase,
    },
  });
}

test("isUserPlatformAdmin trusts app_metadata.platform_role only and ignores user_metadata spoofing", () => {
  const guards = buildGuardsSubject({});

  assert.equal(guards.isUserPlatformAdmin(null), false);
  assert.equal(
    guards.isUserPlatformAdmin({
      id: "u1",
      app_metadata: {},
      user_metadata: { platform_role: "admin" },
    }),
    false,
    "user_metadata.platform_role must never grant admin privileges",
  );
  assert.equal(
    guards.isUserPlatformAdmin({
      id: "u2",
      app_metadata: { platform_role: "staff" },
      user_metadata: { platform_role: "admin" },
    }),
    false,
  );
  assert.equal(
    guards.isUserPlatformAdmin({
      id: "u3",
      app_metadata: { platform_role: "admin" },
      user_metadata: {},
    }),
    true,
  );
});

test("API authorization guards isolate Unauthenticated, Customer, Staff, Owner, and non-member Platform Admin", async () => {
  // 1. Unauthenticated -> 401 with private, no-store
  const anonGuards = buildGuardsSubject({ user: null });
  const anonAdmin = await anonGuards.requireApiPlatformAdmin();
  assert.equal(anonAdmin.errorResponse.status, 401);
  assert.equal(anonAdmin.errorResponse.headers.get("cache-control"), "private, no-store");

  const anonBiz = await anonGuards.requireApiBusinessAccess(BIZ_ID);
  assert.equal(anonBiz.errorResponse.status, 401);
  assert.equal(anonBiz.errorResponse.headers.get("cache-control"), "private, no-store");

  // 2. Customer (0 memberships, spoofed user_metadata) -> denied Admin (403) and Business (403)
  const custGuards = buildGuardsSubject({
    user: {
      id: "cust-1",
      email_confirmed_at: "2026-12-25T00:00:00Z",
      app_metadata: { platform_role: "user" },
      user_metadata: { platform_role: "admin" },
    },
    membership: null,
  });
  const custAdmin = await custGuards.requireApiPlatformAdmin();
  assert.equal(custAdmin.errorResponse.status, 403);
  assert.equal(custAdmin.errorResponse.headers.get("cache-control"), "private, no-store");

  const custBiz = await custGuards.requireApiBusinessAccess(BIZ_ID);
  assert.equal(custBiz.errorResponse.status, 403);
  assert.equal(custBiz.errorResponse.headers.get("cache-control"), "private, no-store");

  // 3. Staff -> allowed operational access, denied Owner-only access (403), denied Admin (403)
  const staffGuards = buildGuardsSubject({
    user: {
      id: "staff-1",
      email_confirmed_at: "2026-12-25T00:00:00Z",
      app_metadata: { platform_role: "user" },
    },
    membership: {
      id: "mem-staff",
      business_id: BIZ_ID,
      role: "staff",
      display_name: "Staff",
      is_active: true,
    },
  });
  const staffOps = await staffGuards.requireApiBusinessAccess(BIZ_ID);
  assert.equal(staffOps.errorResponse, null);
  assert.equal(staffOps.membership.role, "staff");

  const staffOwnerOnly = await staffGuards.requireApiBusinessAccess(BIZ_ID, { requireOwner: true });
  assert.equal(staffOwnerOnly.errorResponse.status, 403);
  assert.equal(staffOwnerOnly.errorResponse.headers.get("cache-control"), "private, no-store");

  const staffAdmin = await staffGuards.requireApiPlatformAdmin();
  assert.equal(staffAdmin.errorResponse.status, 403);

  // 4. Owner -> allowed Owner-only access, denied Platform Admin (403)
  const ownerGuards = buildGuardsSubject({
    user: {
      id: "owner-1",
      email_confirmed_at: "2026-12-25T00:00:00Z",
      app_metadata: { platform_role: "user" },
    },
    membership: {
      id: "mem-owner",
      business_id: BIZ_ID,
      role: "owner",
      display_name: "Owner",
      is_active: true,
    },
  });
  const ownerRes = await ownerGuards.requireApiBusinessAccess(BIZ_ID, { requireOwner: true });
  assert.equal(ownerRes.errorResponse, null);
  assert.equal(ownerRes.membership.role, "owner");

  const ownerAdmin = await ownerGuards.requireApiPlatformAdmin();
  assert.equal(ownerAdmin.errorResponse.status, 403);

  // 5. Non-member Platform Admin -> allowed Platform Admin, denied tenant Business access (403)
  const adminGuards = buildGuardsSubject({
    user: {
      id: "admin-1",
      email_confirmed_at: "2026-12-25T00:00:00Z",
      app_metadata: { platform_role: "admin" },
    },
    membership: null,
  });
  const adminOk = await adminGuards.requireApiPlatformAdmin();
  assert.equal(adminOk.errorResponse, null);

  const adminTenantRes = await adminGuards.requireApiBusinessAccess(BIZ_ID);
  assert.equal(adminTenantRes.errorResponse.status, 403);
  assert.equal(adminTenantRes.errorResponse.headers.get("cache-control"), "private, no-store");
});

test("Page guards enforce login, admin_forbidden, business_forbidden, and owner_required redirects", async () => {
  const custGuards = buildGuardsSubject({
    user: {
      id: "cust-1",
      app_metadata: { platform_role: "user" },
      user_metadata: { platform_role: "admin" },
    },
    membership: null,
  });

  await assert.rejects(
    () => custGuards.requirePlatformAdminPage(),
    (err) => err instanceof RedirectSignal && err.url === "/account?error=admin_forbidden",
  );
  await assert.rejects(
    () => custGuards.requireBusinessAccessPage(BIZ_ID, `/dashboard/${BIZ_ID}`),
    (err) => err instanceof RedirectSignal && err.url === "/dashboard?error=business_forbidden",
  );

  const staffGuards = buildGuardsSubject({
    user: { id: "staff-1", app_metadata: { platform_role: "user" } },
    membership: {
      id: "mem-staff",
      business_id: BIZ_ID,
      role: "staff",
      display_name: "Staff",
      is_active: true,
    },
  });
  await assert.rejects(
    () =>
      staffGuards.requireBusinessAccessPage(BIZ_ID, `/dashboard/${BIZ_ID}/billing`, {
        requireOwner: true,
      }),
    (err) => err instanceof RedirectSignal && err.url === `/dashboard/${BIZ_ID}?error=owner_required`,
  );

  const adminGuards = buildGuardsSubject({
    user: { id: "admin-1", app_metadata: { platform_role: "admin" } },
    membership: null,
  });
  await assert.rejects(
    () => adminGuards.requireBusinessAccessPage(BIZ_ID, `/dashboard/${BIZ_ID}`),
    (err) => err instanceof RedirectSignal && err.url === "/dashboard?error=business_forbidden",
  );
});
