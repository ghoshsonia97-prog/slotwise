import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = process.cwd();
const MIGRATION_15_FILENAME =
  "20261220192550_restrict_rls_auto_enable_execution.sql";
const MIGRATION_15_PATH = path.join(
  ROOT,
  "supabase/migrations",
  MIGRATION_15_FILENAME,
);

function stripComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--.*$/gm, "");
}

test("Migration 15 sorts strictly after 14B and revokes EXECUTE cleanly without recreating or dropping objects", () => {
  assert.ok(fs.existsSync(MIGRATION_15_PATH), "Migration 15 SQL must exist");

  const files = fs
    .readdirSync(path.join(ROOT, "supabase/migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort();

  assert.ok(
    files.indexOf("20261219220657_queue_session_and_ticket_security.sql") <
      files.indexOf(MIGRATION_15_FILENAME),
    "Migration 15 must sort strictly after Migration 14B",
  );

  const sql = stripComments(fs.readFileSync(MIGRATION_15_PATH, "utf8"));

  assert.match(
    sql,
    /pg_catalog\.to_regprocedure\(\s*'public\.rls_auto_enable\(\)'\s*\)\s+is not null/i,
  );
  assert.match(
    sql,
    /revoke all on function public\.rls_auto_enable\(\) from public,\s*anon,\s*authenticated;/i,
  );

  // Must preserve function definition & event trigger without dropping/recreating or touching unrelated objects
  assert.equal(/\bdrop\b/i.test(sql), false, "Must not DROP any object");
  assert.equal(/\bcreate\b/i.test(sql), false, "Must not CREATE/replace function or trigger");
  assert.equal(/\balter\b/i.test(sql), false, "Must not ALTER unrelated objects");
  assert.equal(/\bgrant\b/i.test(sql), false, "Must not GRANT privileges");
  assert.equal(/private\./i.test(sql), false, "Must not modify unrelated private.* privileges");
});
