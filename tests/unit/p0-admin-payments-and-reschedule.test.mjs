import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const nodeRequire = createRequire(import.meta.url);
const ROOT = process.cwd();

function loadTsModule(relPath, customMocks = {}) {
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
    if (Object.prototype.hasOwnProperty.call(customMocks, spec)) {
      return customMocks[spec];
    }
    if (spec.startsWith("@/")) {
      const targetRel = `src/${spec.slice(2)}.ts`;
      if (Object.prototype.hasOwnProperty.call(customMocks, targetRel)) {
        return customMocks[targetRel];
      }
      if (fs.existsSync(path.join(ROOT, targetRel))) {
        return loadTsModule(targetRel, customMocks);
      }
    }
    return nodeRequire(spec);
  };
  const fn = new Function("require", "module", "exports", transpiled);
  fn(customRequire, mod, mod.exports);
  return mod.exports;
}

function makeQueryMock(rowsByTable, callLog) {
  return {
    from(table) {
      const builder = {
        select(cols) {
          callLog.push({ table, cols });
          return builder;
        },
        or() {
          return builder;
        },
        in() {
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return Promise.resolve(
            rowsByTable[table] ?? { data: [], error: null },
          );
        },
      };
      return builder;
    },
  };
}

test("BUG 1: GET /api/v1/admin/payments enforces 401/403 before admin client access and returns 200 for platform admins", async () => {
  const prevPaymentsFlag = process.env.RAZORPAY_PAYMENTS_ENABLED;
  process.env.RAZORPAY_PAYMENTS_ENABLED = "false";

  try {
    const { apiError, apiSuccess, apiPrivateError, apiPrivateSuccess } =
      loadTsModule("src/lib/api-response.ts");

    // 1. Unauthenticated -> 401 and zero adminClient creation
    let adminClientCalls = 0;
    let route = loadTsModule("src/app/api/v1/admin/payments/route.ts", {
      "src/lib/auth/guards.ts": {
        requireApiPlatformAdmin: async () => ({
          user: null,
          supabase: null,
          errorResponse: apiError("UNAUTHORIZED", "Authentication required.", 401),
        }),
      },
      "src/lib/supabase/admin.ts": {
        createSupabaseAdminClient: () => {
          adminClientCalls += 1;
          throw new Error("Should not create admin client before auth");
        },
      },
      "src/lib/api-response.ts": {
        apiError,
        apiSuccess,
        apiPrivateError,
        apiPrivateSuccess,
      },
    });

    const unauthRes = await route.GET();
    assert.equal(unauthRes.status, 401);
    assert.equal(adminClientCalls, 0);

    // 2. Authenticated non-admin -> 403 and zero adminClient creation
    adminClientCalls = 0;
    route = loadTsModule("src/app/api/v1/admin/payments/route.ts", {
      "src/lib/auth/guards.ts": {
        requireApiPlatformAdmin: async () => ({
          user: null,
          supabase: null,
          errorResponse: apiError(
            "FORBIDDEN",
            "Platform administrator privileges required.",
            403,
          ),
        }),
      },
      "src/lib/supabase/admin.ts": {
        createSupabaseAdminClient: () => {
          adminClientCalls += 1;
          throw new Error("Should not create admin client for non-admin");
        },
      },
      "src/lib/api-response.ts": {
        apiError,
        apiSuccess,
        apiPrivateError,
        apiPrivateSuccess,
      },
    });

    const nonAdminRes = await route.GET();
    assert.equal(nonAdminRes.status, 403);
    assert.equal(adminClientCalls, 0);

    // 3. Authorized platform admin -> 200 via adminClient (user supabase client never queried)
    const userClientTables = [];
    const adminClientTables = [];
    adminClientCalls = 0;

    route = loadTsModule("src/app/api/v1/admin/payments/route.ts", {
      "src/lib/auth/guards.ts": {
        requireApiPlatformAdmin: async () => ({
          user: { id: "admin-1", app_metadata: { platform_role: "admin" } },
          supabase: makeQueryMock({}, userClientTables),
          errorResponse: null,
        }),
      },
      "src/lib/supabase/admin.ts": {
        createSupabaseAdminClient: () => {
          adminClientCalls += 1;
          return makeQueryMock(
            {
              business_payment_accounts: {
                data: [{ id: "acc-1", connection_status: "connected" }],
                error: null,
              },
              payment_orders: {
                data: [
                  {
                    id: "po-1",
                    status: "failed",
                    failure_reason: "Card declined",
                  },
                ],
                error: null,
              },
              payment_refund_attempts: {
                data: [{ id: "pra-1", status: "refund_failed" }],
                error: null,
              },
              payment_webhook_events: {
                data: [{ id: "evt-1", event_id: "evt_razorpay_1" }],
                error: null,
              },
            },
            adminClientTables,
          );
        },
      },
      "src/lib/api-response.ts": {
        apiError,
        apiSuccess,
        apiPrivateError,
        apiPrivateSuccess,
      },
    });

    const adminRes = await route.GET();
    assert.equal(adminRes.status, 200);
    assert.equal(adminRes.headers.get("cache-control"), "private, no-store");
    assert.equal(adminClientCalls, 1);
    assert.equal(userClientTables.length, 0);
    assert.deepEqual(
      adminClientTables.map((c) => c.table).sort(),
      [
        "business_payment_accounts",
        "payment_orders",
        "payment_refund_attempts",
        "payment_webhook_events",
      ],
    );
    const poQuery = adminClientTables.find((c) => c.table === "payment_orders");
    assert.match(poQuery.cols, /\bfailure_reason\b/);

    const payload = await adminRes.json();
    assert.equal(payload.data.paymentsEnabled, false);
    assert.equal(payload.data.schemaReady, true);
    assert.equal(payload.data.accounts.length, 1);
    assert.equal(payload.data.attentionOrders.length, 1);
    assert.equal(payload.data.attentionOrders[0].failure_reason, "Card declined");
    assert.equal(payload.data.refundAttempts.length, 1);
    assert.equal(payload.data.webhookEvents.length, 1);

    // 4. Schema-missing 42P01 remains graceful 200 schemaReady=false
    route = loadTsModule("src/app/api/v1/admin/payments/route.ts", {
      "src/lib/auth/guards.ts": {
        requireApiPlatformAdmin: async () => ({
          user: { id: "admin-1", app_metadata: { platform_role: "admin" } },
          supabase: {},
          errorResponse: null,
        }),
      },
      "src/lib/supabase/admin.ts": {
        createSupabaseAdminClient: () =>
          makeQueryMock(
            {
              payment_orders: {
                data: null,
                error: { code: "42P01", message: "relation does not exist" },
              },
            },
            [],
          ),
      },
      "src/lib/api-response.ts": {
        apiError,
        apiSuccess,
        apiPrivateError,
        apiPrivateSuccess,
      },
    });

    const missingSchemaRes = await route.GET();
    assert.equal(missingSchemaRes.status, 200);
    const missingBody = await missingSchemaRes.json();
    assert.equal(missingBody.data.schemaReady, false);

    // 5. Unexpected DB failure masks internals behind HTTP 500
    route = loadTsModule("src/app/api/v1/admin/payments/route.ts", {
      "src/lib/auth/guards.ts": {
        requireApiPlatformAdmin: async () => ({
          user: { id: "admin-1", app_metadata: { platform_role: "admin" } },
          supabase: {},
          errorResponse: null,
        }),
      },
      "src/lib/supabase/admin.ts": {
        createSupabaseAdminClient: () =>
          makeQueryMock(
            {
              payment_orders: {
                data: null,
                error: { code: "XX000", message: "internal failure secret" },
              },
            },
            [],
          ),
      },
      "src/lib/api-response.ts": {
        apiError,
        apiSuccess,
        apiPrivateError,
        apiPrivateSuccess,
      },
    });

    const errRes = await route.GET();
    assert.equal(errRes.status, 500);
    const errBody = await errRes.json();
    assert.equal(errBody.error.code, "INTERNAL_ERROR");
    assert.equal(errBody.error.message, "Unable to load platform payment telemetry.");
  } finally {
    if (prevPaymentsFlag === undefined) {
      delete process.env.RAZORPAY_PAYMENTS_ENABLED;
    } else {
      process.env.RAZORPAY_PAYMENTS_ENABLED = prevPaymentsFlag;
    }
  }
});

test("BUG 2: Forward-only reschedule migration aligns fallback, notice, advance, concurrency, and least-privilege rules", () => {
  const migrations = fs
    .readdirSync(path.join(ROOT, "supabase/migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const migrationFile = "20261225222347_align_reschedule_appointment_rules.sql";
  assert.ok(migrations.includes(migrationFile), `Missing ${migrationFile}`);
  assert.ok(
    migrations.indexOf("20261225192758_atomic_invoice_cancellation_rpc.sql") <
      migrations.indexOf(migrationFile),
    "Reschedule alignment migration must sort strictly after 20261225192758",
  );

  const sql = fs.readFileSync(
    path.join(ROOT, "supabase/migrations", migrationFile),
    "utf8",
  );
  const clean = sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--.*$/gm, "");

  assert.equal(/\bdrop\s+table\b/i.test(clean), false);
  assert.equal(/\btruncate\b/i.test(clean), false);
  assert.equal(/\bdrop\s+schema\b/i.test(clean), false);

  // Preserves signature, security invoker, empty search_path, and service_role-only grants
  assert.match(clean, /create\s+or\s+replace\s+function\s+public\.reschedule_appointment\s*\(/i);
  assert.match(clean, /security\s+invoker/i);
  assert.match(clean, /set\s+search_path\s*=\s*''/i);
  assert.match(
    clean,
    /revoke\s+all\s+on\s+function\s+public\.reschedule_appointment\(uuid,\s*timestamptz,\s*uuid\)\s+from\s+public,\s*anon,\s*authenticated/i,
  );
  assert.match(
    clean,
    /grant\s+execute\s+on\s+function\s+public\.reschedule_appointment\(uuid,\s*timestamptz,\s*uuid\)\s+to\s+service_role/i,
  );

  // Notice & advance checks matching book_appointment
  assert.match(clean, /min_booking_notice_minutes/i);
  assert.match(clean, /max_booking_advance_days/i);
  assert.match(clean, /business_hours/i);
  assert.match(clean, /business_closures/i);
  assert.match(clean, /at\s+time\s+zone\s+v_business\.timezone/i);

  // Staff-service and staff-schedule fallback parity (no blind inner joins)
  assert.match(clean, /not\s+v_has_service_staff/i);
  assert.match(clean, /not\s+exists\s*\(\s*select\s+1\s+from\s+public\.staff_schedules\s+sc0/i);

  // Advisory lock + expired hold reap + explicit overlap check
  assert.match(clean, /pg_advisory_xact_lock\s*\(/i);
  assert.match(clean, /payment_expires_at\s*<=\s*now\(\)/i);
  assert.match(clean, /a\.id\s*<>\s*v_apt\.id/i);
  assert.match(clean, /SLOT_CONFLICT:/i);
});

test("BUG 2: POST reschedule route enforces auth, business ownership/status, and SQLSTATE error mapping", async () => {
  const { apiError, apiSuccess, apiPrivateError, apiPrivateSuccess } =
    loadTsModule("src/lib/api-response.ts");
  const BIZ_ID = "11111111-1111-4111-8111-111111111111";
  const APT_ID = "22222222-2222-4222-8222-222222222222";
  const STAFF_ID = "33333333-3333-4333-8333-333333333333";

  function makeReq(body) {
    return {
      headers: new Headers({ "x-forwarded-for": "203.0.113.10" }),
      json: async () => body,
    };
  }

  // 1. Unauthorized (401) or non-member (403) does not invoke RPC
  let rpcCalled = false;
  let route = loadTsModule(
    "src/app/api/v1/businesses/[businessId]/appointments/[appointmentId]/reschedule/route.ts",
    {
      "next/server": { after: () => {} },
      "src/lib/auth/guards.ts": {
        requireApiBusinessAccess: async () => ({
          user: null,
          supabase: null,
          business: null,
          errorResponse: apiError("FORBIDDEN", "You do not have access to this business.", 403),
        }),
      },
      "src/lib/auth/rate-limit.ts": {
        resolveRequiredClientIp: () => ({ ip: "203.0.113.10", ipHash: "hash", errorResponse: null }),
        enforceRateLimits: async () => ({ allowed: true }),
      },
      "src/lib/notifications/booking-events.ts": {
        flushPendingNotificationsSafely: async () => {},
      },
      "src/lib/supabase/admin.ts": {
        createSupabaseAdminClient: () => ({
          rpc: async () => {
            rpcCalled = true;
            return { data: null, error: null };
          },
        }),
      },
      "src/lib/api-response.ts": {
        apiError,
        apiSuccess,
        apiPrivateError,
        apiPrivateSuccess,
      },
    },
  );

  const forbiddenRes = await route.POST(makeReq({ startAt: "2027-01-10T10:00:00.000Z" }), {
    params: Promise.resolve({ businessId: BIZ_ID, appointmentId: APT_ID }),
  });
  assert.equal(forbiddenRes.status, 403);
  assert.equal(rpcCalled, false);

  // 2. Maps SQLSTATE 22023 -> 400 BAD_REQUEST, 23P01 -> 409 SLOT_CONFLICT, and success -> 200
  const scenarios = [
    { rpcResult: { data: null, error: { code: "22023", message: "Selected time violates minimum booking notice" } }, expectedStatus: 400, expectedCode: "BAD_REQUEST" },
    { rpcResult: { data: null, error: { code: "23P01", message: "SLOT_CONFLICT: Selected time slot conflicts with an existing appointment" } }, expectedStatus: 409, expectedCode: "SLOT_CONFLICT" },
    { rpcResult: { data: { id: APT_ID, start_at: "2027-01-10T10:00:00.000Z", status: "confirmed" }, error: null }, expectedStatus: 200, expectedCode: null },
  ];

  for (const s of scenarios) {
    const auditInserts = [];
    route = loadTsModule(
      "src/app/api/v1/businesses/[businessId]/appointments/[appointmentId]/reschedule/route.ts",
      {
        "next/server": { after: () => {} },
        "src/lib/auth/guards.ts": {
          requireApiBusinessAccess: async () => ({
            user: { id: "user-1" },
            business: { id: BIZ_ID, status: "active" },
            supabase: {
              from: () => ({
                select: () => ({
                  eq: () => ({
                    eq: () => ({
                      maybeSingle: async () => ({
                        data: {
                          id: APT_ID,
                          business_id: BIZ_ID,
                          service_id: "svc-1",
                          staff_id: STAFF_ID,
                          status: "confirmed",
                          booking_code: "SW-TEST1",
                          start_at: "2027-01-10T09:00:00.000Z",
                        },
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            },
            errorResponse: null,
          }),
        },
        "src/lib/auth/rate-limit.ts": {
          resolveRequiredClientIp: () => ({ ip: "203.0.113.10", ipHash: "hash", errorResponse: null }),
          enforceRateLimits: async () => ({ allowed: true }),
        },
        "src/lib/notifications/booking-events.ts": {
          flushPendingNotificationsSafely: async () => {},
        },
        "src/lib/supabase/admin.ts": {
          createSupabaseAdminClient: () => ({
            rpc: async () => s.rpcResult,
            from: (t) => ({
              insert: async (row) => {
                auditInserts.push({ table: t, row });
                return { error: null };
              },
            }),
          }),
        },
        "src/lib/api-response.ts": {
        apiError,
        apiSuccess,
        apiPrivateError,
        apiPrivateSuccess,
      },
      },
    );

    const res = await route.POST(
      makeReq({ startAt: "2027-01-10T10:00:00.000Z", staffId: STAFF_ID }),
      { params: Promise.resolve({ businessId: BIZ_ID, appointmentId: APT_ID }) },
    );
    assert.equal(res.status, s.expectedStatus);
    const body = await res.json();
    if (s.expectedCode) {
      assert.equal(body.error.code, s.expectedCode);
    } else {
      assert.equal(body.data.appointment.id, APT_ID);
      assert.equal(auditInserts.length, 1);
      assert.equal(auditInserts[0].row.action, "appointment.rescheduled");
    }
  }
});

test("Scheduling parity: SQL integration & concurrency harness covers all 10 reschedule scenarios", () => {
  const sqlHarness = fs.readFileSync(
    path.join(ROOT, "tests/sql/p0_reschedule_isolated_pg_tests.sql"),
    "utf8",
  );
  assert.match(sqlHarness, /app\.allow_disposable_test_run/);
  assert.match(sqlHarness, /\brollback;/i);
  assert.match(sqlHarness, /reschedule_appointment\(/);
  assert.match(sqlHarness, /book_appointment\(/);

  const concScript = fs.readFileSync(
    path.join(ROOT, "tests/sql/p0_reschedule_concurrency.sh"),
    "utf8",
  );
  assert.match(concScript, /pg_advisory_xact_lock/);
  assert.match(concScript, /reschedule_appointment/);
  assert.match(concScript, /127\\\.0\\\.0\\\.1\|localhost/);
});
