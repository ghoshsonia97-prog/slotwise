import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

// Note: Static source assertions verify SQL/script structure only; runtime
// PostgreSQL triggers, RLS, and concurrency require isolated DB execution.

const ROOT = process.cwd();
const MIGRATION_03_PATH = path.join(
  ROOT,
  "supabase/migrations/20261212101012_private_helpers_and_triggers.sql",
);
const MIGRATION_14A_PATH = path.join(
  ROOT,
  "supabase/migrations/20261219202011_business_member_and_limit_security.sql",
);
const MIGRATION_14B_PATH = path.join(
  ROOT,
  "supabase/migrations/20261219220657_queue_session_and_ticket_security.sql",
);
const ISOLATED_SQL_TEST_PATH = path.join(
  ROOT,
  "tests/sql/phase_1b2_isolated_pg_tests.sql",
);
const CONCURRENCY_SH_PATH = path.join(
  ROOT,
  "tests/sql/phase_1b2_two_session_concurrency.sh",
);

function stripComments(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/--.*$/gm, "");
}

function extractFunctionBody(sql, qualifiedName) {
  const escaped = qualifiedName.replace(".", "\\.");
  const match = sql.match(
    new RegExp(
      `create or replace function ${escaped}\\([\\s\\S]*?\\)\\s*returns[\\s\\S]*?as\\s+(\\$(?:[A-Za-z_][A-Za-z0-9_]*)?\\$)([\\s\\S]*?)\\1;`,
      "i",
    ),
  );
  assert.ok(match, `Expected function body for ${qualifiedName}`);
  return match[2];
}

function extractBeforeTriggers(sql, qualifiedTable) {
  const escapedTable = qualifiedTable.replace(".", "\\.");
  const regex = new RegExp(
    `create trigger\\s+([a-z0-9_]+)\\s+before\\s+([^\\n]+?)\\s+on\\s+${escapedTable}\\b`,
    "gi",
  );
  const triggers = [];
  for (const match of sql.matchAll(regex)) {
    triggers.push({
      name: match[1],
      timing: `before ${match[2].trim().toLowerCase()}`,
    });
  }
  return triggers;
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
      files.indexOf("20261219202011_business_member_and_limit_security.sql"),
  );
  assert.ok(
    files.indexOf("20261219202011_business_member_and_limit_security.sql") <
      files.indexOf("20261219220657_queue_session_and_ticket_security.sql"),
  );

  for (const filePath of [MIGRATION_14A_PATH, MIGRATION_14B_PATH]) {
    const clean = stripComments(fs.readFileSync(filePath, "utf8"));
    assert.equal(/\bdrop\s+table\b/i.test(clean), false, `Forbidden DROP TABLE in ${filePath}`);
    assert.equal(/\btruncate\b/i.test(clean), false, `Forbidden TRUNCATE in ${filePath}`);
    assert.equal(/\bdrop\s+schema\b/i.test(clean), false, `Forbidden DROP SCHEMA in ${filePath}`);
    assert.equal(/\bpending_payment\b/i.test(clean), false, `Payment draft symbol leaked in ${filePath}`);
  }

  const clean14A = stripComments(fs.readFileSync(MIGRATION_14A_PATH, "utf8"));
  for (const tbl of ["businesses", "business_members", "services", "appointments", "profiles"]) {
    assert.equal(
      new RegExp(`delete\\s+from\\s+(?:public\\.)?${tbl}\\b`, "i").test(clean14A),
      false,
      `Must not delete from source table ${tbl}`,
    );
  }
});

test("Migration 14A Decision #1: strict least-privilege media config, helper, trigger, and origin seeding", () => {
  const sql = stripComments(fs.readFileSync(MIGRATION_14A_PATH, "utf8"));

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

  const validateBody = extractFunctionBody(sql, "private.validate_business_media_urls");
  assert.match(
    sql,
    /create or replace function private\.validate_business_media_urls\(\)[\s\S]*?security definer[\s\S]*?set search_path = ''/i,
  );
  assert.match(
    sql,
    /create or replace function private\.is_valid_business_media_url\([\s\S]*?security definer[\s\S]*?set search_path = ''/i,
  );

  const insertOnlySection = validateBody.match(/if tg_op = 'INSERT' then([\s\S]*?)elsif tg_op = 'UPDATE' then/i);
  assert.ok(insertOnlySection, "validate_business_media_urls must separate INSERT and UPDATE cleanly");
  assert.equal(/\bold\./i.test(insertOnlySection[1]), false, "INSERT branch must never reference OLD");

  const helperBody = extractFunctionBody(sql, "private.is_valid_business_media_url");
  assert.match(helperBody, /left\(p_url,\s*char_length\(v_prefix\)\)\s*<>\s*v_prefix/i);
  assert.match(helperBody, /storage\/v1\/object\/public\/business-logos\//i);
  assert.match(helperBody, /v_filename\s*!~\s*'\\\.\\\.'/i);
  assert.match(helperBody, /using errcode = '55000'/i);
});

test("Migration 14A Pending Limit, Admin Protection & Real Trigger Ordering across Migrations 03 + 14A", () => {
  const sql03 = stripComments(fs.readFileSync(MIGRATION_03_PATH, "utf8"));
  const sql14A = stripComments(fs.readFileSync(MIGRATION_14A_PATH, "utf8"));

  const limitBody = extractFunctionBody(sql14A, "private.enforce_pending_business_limit");
  assert.match(limitBody, /pg_catalog\.pg_advisory_xact_lock\(\s*pg_catalog\.hashtext\('biz_pending'\),\s*pg_catalog\.hashtext\(new\.owner_id::text\)/i);
  assert.match(limitBody, /v_pending_count >= 3/i);
  assert.match(limitBody, /PENDING_BUSINESS_LIMIT/i);
  assert.match(limitBody, /old\.status is distinct from 'pending_verification'::public\.business_status/i);
  assert.match(limitBody, /new\.owner_id is distinct from old\.owner_id/i);
  assert.match(limitBody, /and b\.id <> old\.id/i);

  const insertBranch = limitBody.match(/if tg_op = 'INSERT' then([\s\S]*?)elsif tg_op = 'UPDATE' then/i);
  assert.ok(insertBranch, "Pending cap condition must separate INSERT and UPDATE");
  assert.equal(/\bold\./i.test(insertBranch[1]), false, "Pending cap INSERT branch must never reference OLD");

  // Meaningful admin-field and publishing protection checks
  const adminBody = extractFunctionBody(sql14A, "private.protect_business_admin_fields");
  assert.match(adminBody, /if not private\.is_platform_admin\(\) then/i);
  assert.match(adminBody, /new\.status is distinct from old\.status/i);
  assert.match(adminBody, /new\.approved_at is distinct from old\.approved_at/i);
  assert.match(adminBody, /new\.approved_by is distinct from old\.approved_by/i);
  assert.match(adminBody, /new\.owner_id is distinct from old\.owner_id/i);
  assert.match(adminBody, /if new\.is_published = true\s+and new\.status <> 'active'::public\.business_status/i);

  assert.match(
    sql14A,
    /revoke all on function private\.enforce_pending_business_limit\(\) from public, anon;\s*grant execute on function private\.enforce_pending_business_limit\(\) to authenticated, service_role;/i,
  );
  assert.match(
    sql14A,
    /revoke all on function private\.protect_business_member_fields\(\) from public, anon;\s*grant execute on function private\.protect_business_member_fields\(\) to authenticated, service_role;/i,
  );
  assert.match(
    sql14A,
    /revoke all on function private\.sync_business_public_profile\(\) from public, anon, authenticated;/i,
  );
  assert.match(
    sql14A,
    /revoke all on function private\.sync_business_public_staff_from_member\(\) from public, anon, authenticated;/i,
  );
  assert.match(
    sql14A,
    /revoke all on function private\.sync_business_public_staff_from_profile\(\) from public, anon, authenticated;/i,
  );

  // Extract actual BEFORE trigger definitions from Migrations 03 + 14A and verify alphabetical execution order
  const actualBeforeTriggers = [
    ...extractBeforeTriggers(sql03, "public.businesses"),
    ...extractBeforeTriggers(sql14A, "public.businesses"),
  ].sort((a, b) => a.name.localeCompare(b.name));

  assert.deepEqual(actualBeforeTriggers, [
    { name: "businesses_protect_admin_fields", timing: "before update" },
    { name: "businesses_set_updated_at", timing: "before update" },
    { name: "businesses_validate_media_urls", timing: "before insert or update" },
    { name: "businesses_z_enforce_pending_limit", timing: "before insert or update" },
  ]);
});

test("Migration 14A Decision #2 & SEC-M1/M2/L4: member/primary-owner guard, triggers, and deadlock-free projection sync", () => {
  const sql = stripComments(fs.readFileSync(MIGRATION_14A_PATH, "utf8"));

  assert.match(sql, /revoke insert on table public\.business_members from public, anon, authenticated;/i);
  assert.match(sql, /drop policy if exists business_members_owner_insert on public\.business_members;/i);

  const memberGuard = extractFunctionBody(sql, "private.protect_business_member_fields");
  assert.match(memberGuard, /tg_op = 'UPDATE' and new\.business_id is distinct from old\.business_id/i);
  assert.match(memberGuard, /new\.id is distinct from old\.id/i);
  assert.match(memberGuard, /new\.user_id is distinct from old\.user_id/i);
  assert.match(memberGuard, /new\.created_at is distinct from old\.created_at/i);
  assert.match(memberGuard, /new\.role is distinct from old\.role/i);
  assert.match(memberGuard, /v_business_status not in \('pending_verification', 'active'\)/i);
  assert.match(memberGuard, /if old\.user_id = v_business_owner_id then[\s\S]*?Primary business owner membership cannot be deleted/i);
  assert.match(memberGuard, /if old\.user_id = v_business_owner_id and new\.is_active = false then[\s\S]*?Primary business owner membership cannot be deactivated/i);

  // Verify member & projection triggers exist with expected timings
  assert.match(
    sql,
    /create trigger business_members_protect_fields\s+before insert or update or delete on public\.business_members\s+for each row execute function private\.protect_business_member_fields\(\);/i,
  );
  assert.match(
    sql,
    /create trigger business_members_sync_public_staff\s+after insert or update or delete on public\.business_members\s+for each row execute function private\.sync_business_public_staff_from_member\(\);/i,
  );
  assert.match(
    sql,
    /create trigger business_public_profiles_sync_staff\s+after insert or delete on public\.business_public_profiles\s+for each row execute function private\.sync_business_public_staff_from_profile\(\);/i,
  );

  // SEC-L4 invariant preserved
  assert.match(
    sql,
    /add constraint businesses_published_requires_active\s+check \(not is_published or status = 'active'::public\.business_status\)/i,
  );

  // SEC-M2 projection schema & privilege lockdown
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

  // Deadlock-free DELETE ordering: DELETE branches must exist (>= 0), return old before pub_staff_sync, and backfill uses FOR KEY SHARE OF bm
  for (const [fnName, requireKeyShare] of [
    ["private.sync_business_public_profile", false],
    ["private.sync_business_public_staff_from_profile", true],
    ["private.sync_business_public_staff_from_member", false],
  ]) {
    const body = extractFunctionBody(sql, fnName);
    const deleteMatch = body.match(/if tg_op = 'DELETE' then([\s\S]*?)end if;/i);
    assert.ok(deleteMatch, `${fnName} must explicitly handle tg_op = 'DELETE'`);
    assert.match(deleteMatch[1], /\breturn old;/i, `${fnName} DELETE branch must return old early`);
    assert.equal(/pub_staff_sync/i.test(deleteMatch[1]), false, `${fnName} DELETE branch must never acquire pub_staff_sync`);

    const deletePos = body.indexOf("if tg_op = 'DELETE' then");
    const lockPos = body.indexOf("pub_staff_sync");
    assert.ok(deletePos >= 0, `${fnName} missing DELETE branch`);
    assert.ok(lockPos > deletePos, `${fnName} must acquire pub_staff_sync only after DELETE branch`);
    if (requireKeyShare) {
      assert.match(body, /for key share of bm/i);
    }
  }

  const staffFromMember = extractFunctionBody(sql, "private.sync_business_public_staff_from_member");
  assert.match(staffFromMember, /least\(old\.business_id, new\.business_id\)/i);
  assert.match(staffFromMember, /greatest\(old\.business_id, new\.business_id\)/i);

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

test("Migration 14B Decisions #3 & #4: triggers, terminal protection, timestamps, waiting resets, and maintenance boundary", () => {
  const sql = stripComments(fs.readFileSync(MIGRATION_14B_PATH, "utf8"));

  assert.equal(/alter table public\.queue_tickets\s+add column/i.test(sql), false);
  assert.equal(/no_show_at|skipped_at/i.test(sql), false);

  assert.match(sql, /revoke insert on table public\.queue_tickets from public, anon, authenticated;/i);
  assert.match(sql, /drop policy if exists queue_tickets_member_insert on public\.queue_tickets;/i);

  assert.match(
    sql,
    /add constraint queue_sessions_closed_at_consistent\s+check\s*\(/i,
  );
  assert.match(
    sql,
    /revoke all on function private\.enforce_queue_session_protection\(\) from public, anon;\s*grant execute on function private\.enforce_queue_session_protection\(\) to authenticated, service_role;/i,
  );
  assert.match(
    sql,
    /revoke all on function private\.enforce_queue_ticket_protection\(\) from public, anon;\s*grant execute on function private\.enforce_queue_ticket_protection\(\) to authenticated, service_role;/i,
  );
  assert.match(
    sql,
    /create trigger queue_sessions_enforce_protection\s+before insert or update on public\.queue_sessions\s+for each row execute function private\.enforce_queue_session_protection\(\);/i,
  );
  assert.match(
    sql,
    /create trigger queue_tickets_enforce_protection\s+before update on public\.queue_tickets\s+for each row execute function private\.enforce_queue_ticket_protection\(\);/i,
  );

  const sessionBody = extractFunctionBody(sql, "private.enforce_queue_session_protection");
  assert.match(
    sessionBody,
    /v_is_seq_maintenance boolean := current_user in \('postgres', 'supabase_admin'\)\s+and pg_catalog\.current_setting\('app\.allow_queue_seq_maintenance', true\) = 'on';/i,
  );
  assert.match(sessionBody, /if v_old_status = 'closed' then[\s\S]*if not v_is_seq_maintenance then/i);
  assert.match(sessionBody, /v_new_status <> 'closed'\s+or new\.closed_at is distinct from old\.closed_at/i);
  assert.match(sessionBody, /\(pg_catalog\.to_jsonb\(new\) - 'last_ticket_seq'\) is distinct from \(pg_catalog\.to_jsonb\(old\) - 'last_ticket_seq'\)/i);
  assert.match(sessionBody, /new\.last_ticket_seq = old\.last_ticket_seq \+ 1/i);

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

  // Active business check, terminal-state protection, staff eligibility, transitions, and timestamp bounds
  assert.match(ticketBody, /if v_business_status is distinct from 'active' then/i);
  assert.match(ticketBody, /if v_old_status in \('completed', 'no_show', 'cancelled'\) then[\s\S]*?Terminal queue tickets cannot be modified/i);
  assert.match(ticketBody, /when 'completed', 'no_show', 'cancelled' then[\s\S]*?Terminal queue ticket status % cannot transition to %/i);
  assert.match(ticketBody, /from public\.business_members bm[\s\S]*?bm\.is_active = true/i);
  assert.match(
    ticketBody,
    /if v_new_status = 'waiting' then\s+if new\.called_at is not null\s+or new\.assigned_staff_id is not null/i,
  );
  assert.match(ticketBody, /new\.called_at is null or new\.called_at < coalesce\(old\.called_at, old\.joined_at\)/i);
  assert.match(ticketBody, /new\.serving_started_at is null\s+or new\.serving_started_at < coalesce\(new\.called_at, old\.joined_at\)/i);
  assert.match(ticketBody, /new\.completed_at is null\s+or new\.serving_started_at is null\s+or new\.completed_at < new\.serving_started_at/i);
  assert.match(ticketBody, /if v_new_status = 'no_show' and new\.called_at is null then/i);
  assert.match(ticketBody, /new\.cancelled_at is null\s+or new\.cancelled_at < coalesce\(new\.serving_started_at, new\.called_at, old\.joined_at\)/i);
  assert.match(ticketBody, /called_at is immutable outside transition into called or reset to waiting/i);
  assert.match(ticketBody, /serving_started_at is immutable outside transition into serving/i);
  assert.match(ticketBody, /completed_at is immutable outside transition into completed/i);
  assert.match(ticketBody, /cancelled_at is immutable outside transition into cancelled/i);
});

test("Isolated PostgreSQL integration & two-session concurrency harnesses enforce strict guards and assertions", () => {
  assert.ok(fs.existsSync(ISOLATED_SQL_TEST_PATH), "Isolated SQL test suite must exist");
  assert.ok(fs.existsSync(CONCURRENCY_SH_PATH), "Two-session concurrency script must exist");

  const sqlSuiteRaw = fs.readFileSync(ISOLATED_SQL_TEST_PATH, "utf8");
  const sqlSuite = stripComments(sqlSuiteRaw);
  for (const marker of [
    "1 & 2. POSITIVE / NEGATIVE",
    "3. RLS AND PRIVILEGE TESTS",
    "4. TRIGGER ORDERING VERIFICATION",
    "5, 6, 7 & 10. QUEUE LIFECYCLE, SAME-STATUS, TERMINAL, & MAINTENANCE TESTS",
    "8. BUSINESS / MEMBER / PROJECTION SYNCHRONIZATION TESTS",
  ]) {
    assert.ok(sqlSuiteRaw.includes(marker), `Missing section header: ${marker}`);
  }
  for (const guardToken of [
    "app.allow_disposable_test_run",
    "into strict v_origin",
    "v_origin ~ '[[:space:]]'",
    "Production project storage_origin is explicitly forbidden",
    "when no_data_found or too_many_rows then",
  ]) {
    assert.ok(sqlSuite.includes(guardToken), `Missing active SQL guard check: ${guardToken}`);
  }
  assert.equal(
    /v_origin\s+not\s+in\s*\([\s\S]*?ebxsmlcukmywxjsvjuzi/i.test(sqlSuite),
    false,
    "Isolated SQL guard must never allow production origin in not-in allowlist",
  );
  assert.match(
    sqlSuite,
    /v_origin not in \(\s*'http:\/\/127\.0\.0\.1:54321',\s*'http:\/\/localhost:54321'\s*\)/i,
  );
  // Ensure P0001 negative test never relies on bare raise exception inside exception when sqlstate 'P0001'
  assert.equal(
    /insert into public\.businesses[\s\S]{0,200}raise exception 'Expected PENDING_BUSINESS_LIMIT[\s\S]{0,120}exception when sqlstate 'P0001'/i.test(sqlSuite),
    false,
    "P0001 test must not place bare raise exception inside its own P0001 handler",
  );
  assert.match(sqlSuite, /get stacked diagnostics v_err_msg = MESSAGE_TEXT;/i);

  const concurrencyScript = fs.readFileSync(CONCURRENCY_SH_PATH, "utf8");
  for (const raceId of ["CT-1", "CT-2", "CT-5", "CT-6", "CT-7", "CT-8", "CT-9", "CT-10"]) {
    assert.ok(concurrencyScript.includes(raceId), `Missing concurrency test ${raceId}`);
  }
  assert.equal(/slug like 'ct-%'/i.test(concurrencyScript), false, "Must never delete wildcard slug like 'ct-%'");
  assert.match(concurrencyScript, /\^\s*postgres\(ql\)\?:\/\/.*127\\\.0\\\.0\\\.1\|localhost/i);
  assert.match(concurrencyScript, /grep -qE "\^ERROR:\[\[:space:\]\]\+22023:" "\$\{TMPDIR\}\/ct9_issue\.out"/);
  assert.match(concurrencyScript, /grep -q "\^UPDATE 0\$" "\$\{TMPDIR\}\/ct7_updmem\.out"/);
  assert.match(concurrencyScript, /CT8_B_VAL.*"\$\{TICKET2_ID\}\|overlap"/);
  assert.match(concurrencyScript, /CT8_C_VAL.*"NONE\|overlap"/);
  for (const outName of ["ct8_a.out", "ct8_b.out", "ct8_c.out"]) {
    assert.match(
      concurrencyScript,
      new RegExp(`psql "\\$\\{LOCAL_TEST_DB_URL\\}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -qtAX <<SQL >"\\$\\{TMPDIR\\}\\/${outName.replace(".", "\\.")}"`),
      `CT-8 session ${outName} must enforce -v ON_ERROR_STOP=1`,
    );
  }
});
