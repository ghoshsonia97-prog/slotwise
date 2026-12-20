import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const repoRoot = process.cwd();
const migration16Path = path.join(
  repoRoot,
  'supabase/migrations/20261220193804_restrict_private_trigger_function_execution.sql',
);

const targetFunctions = [
  'private.handle_new_user()',
  'private.on_business_created()',
  'private.prevent_sole_owner_removal()',
  'private.set_updated_at()',
];

test('Migration 16 sorts strictly after Migration 15 and revokes EXECUTE cleanly without mutating definitions or triggers', () => {
  const migrationFiles = fs
    .readdirSync(path.join(repoRoot, 'supabase/migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const idx15 = migrationFiles.indexOf(
    '20261220192550_restrict_rls_auto_enable_execution.sql',
  );
  const idx16 = migrationFiles.indexOf(
    '20261220193804_restrict_private_trigger_function_execution.sql',
  );

  assert.notEqual(idx15, -1, 'Migration 15 must exist');
  assert.notEqual(idx16, -1, 'Migration 16 must exist');
  assert.equal(idx16, idx15 + 1, 'Migration 16 must sort immediately after Migration 15');

  const sql = fs.readFileSync(migration16Path, 'utf8');
  const normalized = sql.toLowerCase();

  for (const fn of targetFunctions) {
    assert.ok(
      normalized.includes(`to_regprocedure('${fn}') is not null`),
      `Expected idempotent existence guard for ${fn}`,
    );
    assert.ok(
      normalized.includes(
        `revoke all on function ${fn} from public, anon, authenticated, service_role;`,
      ),
      `Expected explicit REVOKE ALL for ${fn}`,
    );
  }

  for (const forbidden of [
    'drop function',
    'create function',
    'create or replace',
    'drop trigger',
    'create trigger',
    'alter trigger',
    'grant ',
    'revoke usage on schema private',
  ]) {
    assert.ok(
      !normalized.includes(forbidden),
      `Migration 16 must not contain ${forbidden}`,
    );
  }
});
