import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = process.cwd();
const MIGRATION_14A_PATH = path.join(
  ROOT,
  "supabase/migrations/20261214025514_business_member_and_limit_security.sql",
);
const MIGRATION_14B_PATH = path.join(
  ROOT,
  "supabase/migrations/20261214025515_queue_session_and_ticket_security.sql",
);
const ISOLATED_SQL_TEST_PATH = path.join(
  ROOT,
  "tests/sql/phase_1b2_isolated_pg_tests.sql",
);
const CONCURRENCY_SH_PATH = path.join(
  ROOT,
  "tests/sql/phase_1b2_two_session_concurrency.sh",
);

function stripLineComments(sql) {
  return sql.replace(/--.*$/gm, "");
}

function extractFunctionBody(sql, qualifiedName) {
  const escaped = qualifiedName.replace(".", "\\.");
  const match = sql.match(
    new RegExp(
      `create or replace function ${escaped}\\([\\s\\S]*?\\)\\s*returns[\\s\\S]*?as \\$\\$([\\s\\S]*?)\\$\\$;`,
      "i",
    ),
  );
  assert.ok(match, `Expected function body for ${qualifiedName}`);
  return match[1];
}

test("Migration 14A & 14B exist, sort strictly after Migration 13, and avoid destructive source table changes", () => {
  assert.ok(fs.existsSync(MIGRATION_14A_PATH), "Migration 14A SQL must exist");
  assert.ok(fs.existsSync(MIGRATION_14B_PATH), "Migration 14B SQL must exist");

  const files = fs
    .readdirSync(path.join(ROOT, "supabase/migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  assert.ok(
    files.indexOf("20261213195214_public_rate_limit_rpcs.sql") <
      files.indexOf("20261214025514_business_member_and_limit_security.sql"),
  );
  assert.ok(
    files.indexOf("20261214025514_business_member_and_limit_security.sql") <
      files.indexOf("20261214025515_queue_session_and_ticket_security.sql"),
  );

  for (const filePath of [MIGRATION_14A_PATH, MIGRATION_14B_PATH]) {
    const clean = stripLineComments(fs.readFileSync(filePath, "utf8"));
    assert.equal(/\bdrop\s+table\b/i.test(clean), false, `Forbidden DROP TABLE in ${filePath}`);
    assert.equal(/\btruncate\b/i.test(clean), false, `Forbidden TRUNCATE in ${filePath}`);
    assert.equal(/\bdrop\s+schema\b/i.test(clean), false, `Forbidden DROP SCHEMA in ${filePath}`);
    assert.equal(/\bpending_payment\b/i.test(clean), false, `Payment draft symbol leaked in ${filePath}`);
  }

  // No deletes from core source tables in Migration 14A
  const clean14A = stripLineComments(fs.readFileSync(MIGRATION_14A_PATH, "utf8"));
  for (const tbl of ["businesses", "business_members", "services", "appointments", "profiles"]) {
    assert.equal(
      new RegExp(`delete\\s+from\\s+(?:public\\.)?${tbl}\\b`, "i").test(clean14A),
      false,
      `Must not delete from source table ${tbl}`,
    );
  }
});

test("Migration 14A Decision #1: strict least-privilege media config, helper, trigger, and origin seeding", () => {
  const sql = stripLineComments(fs.readFileSync(MIGRATION_14A_PATH, "utf8"));

  assert.match(sql, /alter table private\.platform_config enable row level security;/i);
  assert.match(
    sql,
    /revoke all on table private\.platform_config from public, anon, authenticated, service_role;/i,
  );
  assert.match(
    sql,
    /values\s*\(\s*'storage_origin'\s*,\s*'https:\/\/ebxsmlcukmywxjsvjuzi\.supabase\.co'\s*\)/i,
  );
  assert.match(
    sql,
    /revoke all on function private\.is_valid_business_media_url\(text, uuid\) from public, anon, authenticated, service_role;/i,
  );
  assert.match(
    sql,
    /revoke all on function private\.validate_business_media_urls\(\) from public, anon, authenticated, service_role;/i,
  );

  // Both functions must be SECURITY DEFINER with empty search_path and zero OLD access on INSERT
  const validateBody = extractFunctionBody(sql, "private.validate_business_media_urls");
  assert.match(
    sql,
    /create or replace function private\.validate_business_media_urls\(\)[\s\S]*?security definer[\s\S]*?set search_path = ''/i,
  );
  assert.match(
    sql,
    /create or replace function private\.is_valid_business_media_url\([\s\S]*?security definer[\s\S]*?set search_path = ''/i,
  );

  // Verify INSERT and UPDATE branches are strictly separated so OLD is never touched during INSERT
  const insertOnlySection = validateBody.match(/if tg_op = 'INSERT' then([\s\S]*?)elsif tg_op = 'UPDATE' then/i);
  assert.ok(insertOnlySection, "validate_business_media_urls must separate INSERT and UPDATE cleanly");
  assert.equal(/\bold\./i.test(insertOnlySection[1]), false, "INSERT branch must never reference OLD");

  // Prefix & traversal guards
  const helperBody = extractFunctionBody(sql, "private.is_valid_business_media_url");
  assert.match(helperBody, /left\(p_url,\s*char_length\(v_prefix\)\)\s*<>\s*v_prefix/i);
  assert.match(helperBody, /storage\/v1\/object\/public\/business-logos\//i);
  assert.match(helperBody, /v_filename\s*!~\s*'\\\.\\\.'/i);
  assert.match(helperBody, /using errcode = '55000'/i);
});

test("Migration 14A Pending Limit & Trigger Ordering: 2-arg lock, INSERT+UPDATE parity, and admin-before-cap ordering", () => {
  const sql = stripLineComments(fs.readFileSync(MIGRATION_14A_PATH, "utf8"));
  const body = extractFunctionBody(sql, "private.enforce_pending_business_limit");

  assert.match(body, /pg_catalog\.pg_advisory_xact_lock\(\s*pg_catalog\.hashtext\('biz_pending'\),\s*pg_catalog\.hashtext\(new\.owner_id::text\)/i);
  assert.match(body, /v_pending_count >= 3/i);
  assert.match(body, /PENDING_BUSINESS_LIMIT/i);
  assert.match(body, /old\.status is distinct from 'pending_verification'::public\.business_status/i);
  assert.match(body, /new\.owner_id is distinct from old\.owner_id/i);
  assert.match(body, /and b\.id <> old\.id/i);

  const insertBranch = body.match(/if tg_op = 'INSERT' then([\s\S]*?)elsif tg_op = 'UPDATE' then/i);
  assert.ok(insertBranch, "Pending cap condition must separate INSERT and UPDATE");
  assert.equal(/\bold\./i.test(insertBranch[1]), false, "Pending cap INSERT branch must never reference OLD");

  // Alphabetical BEFORE trigger ordering on public.businesses:
  //   businesses_protect_admin_fields < businesses_set_updated_at < businesses_validate_media_urls < businesses_z_enforce_pending_limit
  const triggerNames = [
    "businesses_protect_admin_fields",
    "businesses_set_updated_at",
    "businesses_validate_media_urls",
    "businesses_z_enforce_pending_limit",
  ];
  assert.deepEqual([...triggerNames].sort(), triggerNames);
  assert.match(
    sql,
    /create trigger businesses_z_enforce_pending_limit\s+before insert or update on public\.businesses/i,
  );
  assert.match(
    sql,
    /create trigger businesses_validate_media_urls\s+before insert or update on public\.businesses/i,
  );
});

test("Migration 14A Decision #2 & SEC-M1/M2/L4: member insert lockdown, role/tenant guard, and deadlock-free projection sync", () => {
  const sql = stripLineComments(fs.readFileSync(MIGRATION_14A_PATH, "utf8"));

  // Decision #2: owners cannot directly insert arbitrary users into business_members
  assert.match(sql, /revoke insert on table public\.business_members from public, anon, authenticated;/i);
  assert.match(sql, /drop policy if exists business_members_owner_insert on public\.business_members;/i);

  const memberGuard = extractFunctionBody(sql, "private.protect_business_member_fields");
  assert.match(memberGuard, /tg_op = 'UPDATE' and new\.business_id is distinct from old\.business_id/i);
  assert.match(memberGuard, /new\.id is distinct from old\.id/i);
  assert.match(memberGuard, /new\.user_id is distinct from old\.user_id/i);
  assert.match(memberGuard, /new\.created_at is distinct from old\.created_at/i);
  assert.match(memberGuard, /new\.role is distinct from old\.role/i);
  assert.match(memberGuard, /v_business_status not in \('pending_verification', 'active'\)/i);

  // SEC-L4 invariant preserved
  assert.match(
    sql,
    /add constraint businesses_published_requires_active\s+check \(not is_published or status = 'active'::public\.business_status\)/i,
  );

  // SEC-M2 projection schema fidelity (nullable job_title & counter_label; exact 6 view columns)
  assert.match(
    sql,
    /create table if not exists public\.business_public_staff\s*\(\s*id uuid primary key references public\.business_members\(id\) on delete cascade,\s*business_id uuid not null references public\.business_public_profiles\(id\) on delete cascade,\s*display_name text not null,\s*job_title text,\s*counter_label text,\s*is_accepting_queue boolean not null\s*\)/i,
  );
  assert.match(
    sql,
    /revoke insert, update, delete on table public\.business_public_profiles from public, anon, authenticated, service_role;/i,
  );
  assert.match(
    sql,
    /revoke all on table public\.business_public_staff from public, anon, authenticated, service_role;/i,
  );
  assert.match(
    sql,
    /grant select on table public\.business_public_staff to anon, authenticated, service_role;/i,
  );
  assert.match(
    sql,
    /create or replace view public\.public_business_staff\s+with \(security_invoker = true\)\s+as\s+select\s+id,\s+business_id,\s+display_name,\s+job_title,\s+counter_label,\s+is_accepting_queue\s+from public\.business_public_staff;/i,
  );

  // Deadlock-free lock ordering proof in projection sync triggers:
  // DELETE branches must NOT acquire pub_staff_sync; publish backfill uses FOR KEY SHARE OF bm.
  const profileSync = extractFunctionBody(sql, "private.sync_business_public_profile");
  const profileDeleteFirst = profileSync.indexOf("if tg_op = 'DELETE' then");
  const profileLockPos = profileSync.indexOf("pub_staff_sync");
  assert.ok(profileDeleteFirst >= 0 && profileLockPos > profileDeleteFirst);

  const staffFromProfile = extractFunctionBody(sql, "private.sync_business_public_staff_from_profile");
  assert.ok(staffFromProfile.indexOf("if tg_op = 'DELETE' then") < staffFromProfile.indexOf("pub_staff_sync"));
  assert.match(staffFromProfile, /for key share of bm/i);

  const staffFromMember = extractFunctionBody(sql, "private.sync_business_public_staff_from_member");
  assert.ok(staffFromMember.indexOf("if tg_op = 'DELETE' then") < staffFromMember.indexOf("pub_staff_sync"));
  assert.match(staffFromMember, /least\(old\.business_id, new\.business_id\)/i);
  assert.match(staffFromMember, /greatest\(old\.business_id, new\.business_id\)/i);

  // Repointed RLS & lockdown on public.business_members
  assert.match(sql, /revoke all on table public\.business_members from anon;/i);
  assert.match(sql, /drop policy if exists business_members_select_anon_active on public\.business_members;/i);
  for (const policyName of [
    "staff_schedules_select_anon",
    "staff_schedules_select_authenticated",
    "staff_services_select_anon",
    "staff_services_select_authenticated",
  ]) {
    assert.match(sql, new RegExp(`create policy ${policyName}`, "i"));
  }
});

test("Migration 14B Decisions #3 & #4: 23-column schema preserved, explicit waiting resets, +1 seq, and closed maintenance boundary", () => {
  const sql = stripLineComments(fs.readFileSync(MIGRATION_14B_PATH, "utf8"));

  // Decision #4: no new columns added to queue_tickets
  assert.equal(/alter table public\.queue_tickets\s+add column/i.test(sql), false);
  assert.equal(/no_show_at|skipped_at/i.test(sql), false);

  // Revoke direct non-service INSERT on queue_tickets
  assert.match(sql, /revoke insert on table public\.queue_tickets from public, anon, authenticated;/i);
  assert.match(sql, /drop policy if exists queue_tickets_member_insert on public\.queue_tickets;/i);

  // Queue session CHECK & maintenance GUC scoping
  assert.match(
    sql,
    /add constraint queue_sessions_closed_at_consistent\s+check\s*\(/i,
  );
  const sessionBody = extractFunctionBody(sql, "private.enforce_queue_session_protection");
  assert.match(
    sessionBody,
    /v_is_seq_maintenance boolean := current_user in \('postgres', 'supabase_admin'\)\s+and pg_catalog\.current_setting\('app\.allow_queue_seq_maintenance', true\) = 'on';/i,
  );
  assert.match(sessionBody, /if v_old_status = 'closed' then[\s\S]*if not v_is_seq_maintenance then/i);
  assert.match(sessionBody, /v_new_status <> 'closed' or new\.closed_at is distinct from old\.closed_at/i);
  assert.match(sessionBody, /new\.last_ticket_seq = old\.last_ticket_seq \+ 1/i);

  // Queue ticket universal invariants & explicit waiting reset
  const ticketBody = extractFunctionBody(sql, "private.enforce_queue_ticket_protection");
  for (const universalCol of [
    "id",
    "business_id",
    "session_id",
    "service_id",
    "ticket_seq",
    "ticket_number",
    "public_token",
    "source",
    "joined_at",
  ]) {
    assert.match(ticketBody, new RegExp(`new\\.${universalCol} is distinct from old\\.${universalCol}`));
  }

  for (const authCol of [
    "appointment_id",
    "customer_id",
    "customer_name",
    "customer_email",
    "customer_phone",
    "estimated_duration_minutes",
  ]) {
    assert.match(ticketBody, new RegExp(`new\\.${authCol} is distinct from old\\.${authCol}`));
  }

  // Decision #3: waiting requires explicit clearing of assigned_staff_id and timestamps
  assert.match(
    ticketBody,
    /if v_new_status = 'waiting' then\s+if new\.called_at is not null\s+or new\.assigned_staff_id is not null/i,
  );
  assert.match(ticketBody, /if v_new_status = 'no_show' and new\.called_at is null then/i);
  assert.match(ticketBody, /called_at is immutable outside transition into called or reset to waiting/i);
  assert.match(ticketBody, /serving_started_at is immutable outside transition into serving/i);
  assert.match(ticketBody, /completed_at is immutable outside transition into completed/i);
  assert.match(ticketBody, /cancelled_at is immutable outside transition into cancelled/i);
});

test("Isolated PostgreSQL integration & two-session concurrency harnesses cover all 10 required test categories", () => {
  assert.ok(fs.existsSync(ISOLATED_SQL_TEST_PATH), "Isolated SQL test suite must exist");
  assert.ok(fs.existsSync(CONCURRENCY_SH_PATH), "Two-session concurrency script must exist");

  const sqlSuite = fs.readFileSync(ISOLATED_SQL_TEST_PATH, "utf8");
  for (const marker of [
    "1 & 2. POSITIVE / NEGATIVE",
    "3. RLS AND PRIVILEGE TESTS",
    "4. TRIGGER ORDERING VERIFICATION",
    "5, 6, 7 & 10. QUEUE LIFECYCLE, SAME-STATUS, TERMINAL, & MAINTENANCE TESTS",
    "8. BUSINESS / MEMBER / PROJECTION SYNCHRONIZATION TESTS",
    "ebxsmlcukmywxjsvjuzi",
    "app.allow_disposable_test_run",
  ]) {
    assert.ok(sqlSuite.includes(marker), `Missing section or safety guard: ${marker}`);
  }

  const concurrencyScript = fs.readFileSync(CONCURRENCY_SH_PATH, "utf8");
  for (const raceId of ["CT-1", "CT-2", "CT-5", "CT-6", "CT-7", "CT-8", "CT-9", "CT-10"]) {
    assert.ok(concurrencyScript.includes(raceId), `Missing concurrency test ${raceId}`);
  }
  assert.ok(concurrencyScript.includes("ebxsmlcukmywxjsvjuzi"), "Concurrency script must refuse production project");
});
