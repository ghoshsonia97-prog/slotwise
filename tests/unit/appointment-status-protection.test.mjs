import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const ROOT = process.cwd();
const MIGRATION_PATH = path.join(
  ROOT,
  "supabase/migrations/20261213105131_enforce_appointment_status_protection.sql",
);
const CONSTANTS_PATH = path.join(ROOT, "src/lib/constants/business.ts");
const STATUS_ROUTE_PATH = path.join(
  ROOT,
  "src/app/api/v1/businesses/[businessId]/appointments/[appointmentId]/status/route.ts",
);

function loadConstantsModule() {
  const source = fs.readFileSync(CONSTANTS_PATH, "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  }).outputText;

  const mod = { exports: {} };
  const fn = new Function("require", "module", "exports", transpiled);
  fn(() => ({}), mod, mod.exports);
  return mod.exports;
}

test("Phase A2 migration has safe security attributes and zero destructive SQL", () => {
  const sql = fs.readFileSync(MIGRATION_PATH, "utf8");
  const uncommentedSql = sql.replace(/--.*$/gm, "");
  const lower = uncommentedSql.toLowerCase();

  assert.match(lower, /security invoker/);
  assert.match(lower, /set search_path = ''/);
  assert.match(
    lower,
    /revoke insert on table public\.appointments from public, anon, authenticated;/,
  );
  assert.match(
    lower,
    /drop policy if exists appointments_member_insert on public\.appointments;/,
  );
  assert.match(
    lower,
    /create trigger appointments_enforce_status_transition\s+before update on public\.appointments/,
  );

  // Must not reference pending_payment as a Postgres enum literal before Migration 12A
  assert.equal(/'pending_payment'\s*::\s*(?:public\.)?appointment_status/i.test(uncommentedSql), false);
  assert.match(uncommentedSql, /old\.status::text/);
  assert.match(uncommentedSql, /new\.status::text/);

  // Must not contain destructive DDL/DML
  for (const forbidden of [/\bdrop\s+table\b/i, /\btruncate\b/i, /\bcascade\b/i, /\bdelete\s+from\b/i]) {
    assert.equal(forbidden.test(uncommentedSql), false, `Forbidden SQL pattern detected: ${forbidden}`);
  }
});

test("Phase A2 migration protects required immutable columns and active-business invariant", () => {
  const sql = fs.readFileSync(MIGRATION_PATH, "utf8");
  assert.match(sql, /if v_business_status is distinct from 'active' then/);
  assert.match(sql, /current_user in \('service_role', 'postgres', 'supabase_admin'\)/);

  const requiredImmutableCols = [
    "id",
    "business_id",
    "service_id",
    "staff_id",
    "customer_id",
    "customer_name",
    "customer_email",
    "customer_phone",
    "service_name_snapshot",
    "price_snapshot",
    "currency_snapshot",
    "start_at",
    "end_at",
    "blocked_start_at",
    "blocked_end_at",
    "booking_code",
    "checkin_token",
    "created_at",
  ];
  for (const col of requiredImmutableCols) {
    assert.match(
      sql,
      new RegExp(`new\\.${col} is distinct from old\\.${col}`),
      `Missing immutable guard for column ${col}`,
    );
  }

  // Part A: Terminal appointments immutable for authenticated users (even on same-status edits)
  assert.match(
    sql,
    /if v_old_status in \('completed', 'cancelled', 'no_show'\) then/,
  );

  // Part B: Lifecycle timestamps & cancellation metadata tied to their transitions
  for (const lifecycleCol of [
    "checked_in_at",
    "started_at",
    "completed_at",
    "cancelled_at",
    "cancellation_reason",
    "cancelled_by",
  ]) {
    assert.match(
      sql,
      new RegExp(`new\\.${lifecycleCol} is distinct from old\\.${lifecycleCol}`),
      `Missing lifecycle guard for column ${lifecycleCol}`,
    );
  }
});

test("SQL transition matrix aligns strictly with ALLOWED_APPOINTMENT_STATUS_TRANSITIONS", () => {
  const {
    ALLOWED_APPOINTMENT_STATUS_TRANSITIONS,
    canTransitionAppointmentStatus,
  } = loadConstantsModule();
  const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

  assert.deepEqual([...ALLOWED_APPOINTMENT_STATUS_TRANSITIONS.pending_payment], []);
  assert.deepEqual(
    [...ALLOWED_APPOINTMENT_STATUS_TRANSITIONS.pending],
    ["confirmed", "cancelled", "no_show"],
  );
  assert.deepEqual(
    [...ALLOWED_APPOINTMENT_STATUS_TRANSITIONS.confirmed],
    ["checked_in", "completed", "cancelled", "no_show"],
  );
  assert.deepEqual(
    [...ALLOWED_APPOINTMENT_STATUS_TRANSITIONS.checked_in],
    ["in_progress", "completed", "cancelled"],
  );
  assert.deepEqual(
    [...ALLOWED_APPOINTMENT_STATUS_TRANSITIONS.in_progress],
    ["completed", "cancelled"],
  );
  assert.deepEqual([...ALLOWED_APPOINTMENT_STATUS_TRANSITIONS.completed], []);
  assert.deepEqual([...ALLOWED_APPOINTMENT_STATUS_TRANSITIONS.cancelled], []);
  assert.deepEqual([...ALLOWED_APPOINTMENT_STATUS_TRANSITIONS.no_show], []);

  // Verify invalid transitions blocked in TypeScript helper & reflected in SQL
  assert.equal(canTransitionAppointmentStatus("cancelled", "confirmed"), false);
  assert.equal(canTransitionAppointmentStatus("completed", "cancelled"), false);
  assert.equal(canTransitionAppointmentStatus("no_show", "confirmed"), false);
  assert.equal(canTransitionAppointmentStatus("pending", "completed"), false);
  assert.equal(canTransitionAppointmentStatus("checked_in", "no_show"), false);
  assert.equal(canTransitionAppointmentStatus("pending_payment", "confirmed"), false);

  assert.match(sql, /when 'pending' then\s+if v_new_status not in \('confirmed', 'cancelled', 'no_show'\)/);
  assert.match(sql, /when 'confirmed' then\s+if v_new_status not in \('checked_in', 'completed', 'cancelled', 'no_show'\)/);
  assert.match(sql, /when 'checked_in' then\s+if v_new_status not in \('in_progress', 'completed', 'cancelled'\)/);
  assert.match(sql, /when 'in_progress' then\s+if v_new_status not in \('completed', 'cancelled'\)/);
  assert.match(sql, /when 'completed', 'cancelled', 'no_show' then/);
  assert.match(sql, /when 'pending_payment' then\s+if not v_is_privileged_role or v_new_status not in \('pending', 'confirmed', 'cancelled'\)/);
});

test("Status API route preserves compare-and-set update and notification gating", () => {
  const routeCode = fs.readFileSync(STATUS_ROUTE_PATH, "utf8");
  assert.match(routeCode, /\.eq\("id", existing\.id\)/);
  assert.match(routeCode, /\.eq\("business_id", business\.id\)/);
  assert.match(routeCode, /\.eq\("status", existing\.status\)/);
  assert.match(routeCode, /\.maybeSingle\(\)/);
  assert.match(routeCode, /if \(!updated\)\s*\{[\s\S]*?409/);
});
