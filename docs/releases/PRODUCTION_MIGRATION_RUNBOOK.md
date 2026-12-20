# Slotwise — Production Database Migration Runbook

- **Target Supabase Project:** `ebxsmlcukmywxjsvjuzi` (`slotwise`, `ap-south-1`, PostgreSQL `17.12.0.002`)
- **Runbook Status:** **DOCUMENTED RUNBOOK ONLY — DO NOT EXECUTE WITHOUT EXPLICIT PRODUCTION DEPLOYMENT AUTHORIZATION**
- **Currently Applied Production Migrations:** `01–14B` (`20261212100611` through `20261219220657`)

## 1. Pending Migrations (Apply Strictly in Order)

1. **`20261220192550_restrict_rls_auto_enable_execution.sql` (Migration 15)**
   - **SHA-256:** `c22085f1f393b8300e14a8326379420002a7227e0c94cf288d632cbde303f2d5`
   - **Purpose:** Revoke `EXECUTE` on `public.rls_auto_enable()` from `public`, `anon`, and `authenticated` while retaining `postgres` and `service_role`, clearing Security Advisor `0028` and `0029`.
2. **`20261220193804_restrict_private_trigger_function_execution.sql` (Migration 16)**
   - **SHA-256:** `2ad67b5f38c7d7bec6c506016639affb478da317190446e6f722089d39724632`
   - **Purpose:** Revoke direct `EXECUTE` on `private.handle_new_user()`, `private.on_business_created()`, `private.prevent_sole_owner_removal()`, and `private.set_updated_at()` from `public`, `anon`, `authenticated`, and `service_role`, leaving `postgres` only.

## 2. Pre-Deployment Checks

1. **Backup verification (verified existing offline artifacts outside repository):**
   - Logical `pg_dump -Fc` archive: `~/Backups/slotwise/ebxsmlcukmywxjsvjuzi/slotwise-ebxsmlcukmywxjsvjuzi-20261214T222059Z.dump`
   - Storage binary backup directory: `~/Backups/slotwise/ebxsmlcukmywxjsvjuzi/storage/20261218T210101Z`
   - Take a fresh pre-migration logical `pg_dump -Fc` immediately prior to window if production data changed since `2026-12-14`.
2. **Verify local checksums match committed `main` (`9a3d247`):**
   ```bash
   shasum -a 256 \
     supabase/migrations/20261220192550_restrict_rls_auto_enable_execution.sql \
     supabase/migrations/20261220193804_restrict_private_trigger_function_execution.sql
   ```
3. **Verify production migration history stops at `20261219220657`** (`list_migrations` on `ebxsmlcukmywxjsvjuzi`).
4. **Capture pre-migration ACL snapshot (read-only):**
   ```sql
   SELECT
     n.nspname || '.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')' AS fn,
     pg_catalog.pg_get_userbyid(p.proowner) AS owner,
     p.proacl::text AS proacl,
     has_function_privilege('public', p.oid, 'EXECUTE') AS pub_exec,
     has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
     has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
     has_function_privilege('service_role', p.oid, 'EXECUTE') AS sr_exec,
     has_function_privilege('postgres', p.oid, 'EXECUTE') AS pg_exec
   FROM pg_proc p
   JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE (n.nspname = 'public' AND p.proname = 'rls_auto_enable')
      OR (n.nspname = 'private' AND p.proname IN ('handle_new_user', 'on_business_created', 'prevent_sole_owner_removal', 'set_updated_at'))
   ORDER BY fn;
   ```
   Expected pre-migration production baseline: all five show `proacl = null` and `true` across roles.

## 3. Application Procedure (Only After Explicit Authorization)

1. Confirm staging E2E and post-migration checks have passed.
2. Apply **Migration 15** (`restrict_rls_auto_enable_execution`) to `ebxsmlcukmywxjsvjuzi` via authorized Supabase MCP `apply_migration` or controlled release workflow, and record the resulting migration version.
3. Verify Migration 15 ACLs immediately before proceeding.
4. Apply **Migration 16** (`restrict_private_trigger_function_execution`) to `ebxsmlcukmywxjsvjuzi`, and record the resulting migration version.
5. Reconcile any platform-assigned migration version timestamp locally if needed so `supabase/migrations/` stays 1:1 with production `schema_migrations`.

## 4. Post-Migration Verification

1. **Function ACL check** (run the ACL snapshot query above):
   - `public.rls_auto_enable()`: `pub_exec = false`, `anon_exec = false`, `auth_exec = false`, `sr_exec = true`, `pg_exec = true`.
   - Four `private.*` triggers: `pub_exec = false`, `anon_exec = false`, `auth_exec = false`, `sr_exec = false`, `pg_exec = true`.
   - Confirm `private` schema `USAGE` for `authenticated` and `service_role` remains intact for RLS helpers (`is_platform_admin`, `is_business_member`, `is_business_owner`, `is_self_staff`).
2. **Trigger binding check:**
   ```sql
   SELECT t.tgname, tn.nspname || '.' || c.relname AS tbl, t.tgenabled
   FROM pg_trigger t
   JOIN pg_class c ON c.oid = t.tgrelid
   JOIN pg_namespace tn ON tn.oid = c.relnamespace
   WHERE NOT t.tgisinternal
     AND t.tgname IN (
       'on_auth_user_created',
       'businesses_after_insert',
       'business_members_prevent_sole_owner_removal',
       'appointments_set_updated_at',
       'business_members_set_updated_at',
       'businesses_set_updated_at',
       'profiles_set_updated_at',
       'services_set_updated_at'
     )
   UNION ALL
   SELECT evtname, 'pg_event_trigger', evtenabled FROM pg_event_trigger WHERE evtname = 'ensure_rls';
   ```
   All rows must report `O`.
3. **Security Advisor check:** Run `get_advisors(type: "security")` on `ebxsmlcukmywxjsvjuzi` and confirm `0028` and `0029` are no longer reported.

## 5. Incident Response & Least-Privilege Recovery

- Do **not** roll back by restoring `PUBLIC` or `anon` `EXECUTE` privileges (`GRANT EXECUTE ... TO PUBLIC`), which re-exposes Security Advisor findings and breaks least privilege.
- If a specific Supabase-internal trigger role (for example `supabase_auth_admin` during an auth migration/maintenance operation or `service_role` on a table trigger) ever requires narrow `EXECUTE` access on one function, grant only the exact minimal role via a forward migration:
  - Example minimal adjustment if ever demonstrated necessary: `GRANT EXECUTE ON FUNCTION private.handle_new_user() TO supabase_auth_admin;` (never `PUBLIC`, `anon`, or `authenticated`).
- If an unforeseen DDL conflict occurs in `rls_auto_enable()`, verify `ensure_rls` owner (`postgres`) and restore from logical backup only under maintenance control.

## 6. End-to-End Production Release Gate Checklist (18 Steps)

Execute only after explicit written authorization and completed staging sign-off:
1. Obtain explicit production deployment authorization.
2. Reconcile local `main` with `origin/main` cleanly via fast-forward push (`main` currently 6 commits ahead at `9a3d247` + docs commit, `merge-base = d887050`).
3. Complete final code & migration diff review (`supabase/drafts/` excluded).
4. Confirm staging deployment and E2E sign-off (`docs/releases/STAGING_RELEASE_CHECKLIST.md`).
5. Capture a fresh pre-cutover production PostgreSQL logical backup (`pg_dump -Fc` outside repository).
6. Capture/verify fresh production Storage object backup and SHA-256 manifest.
7. Verify backup integrity (`pg_restore --list` / disposable local restore check).
8. Re-verify Migration 15 & Migration 16 SHA-256 checksums match repository.
9. Obtain explicit approval for Migration 15 (`20261220192550_restrict_rls_auto_enable_execution.sql`).
10. Obtain explicit approval for Migration 16 (`20261220193804_restrict_private_trigger_function_execution.sql`).
11. Apply Migration 15 then Migration 16 in chronological order.
12. Verify production `supabase_migrations.schema_migrations` contains both applied versions cleanly.
13. Re-run Supabase Security Advisor on `ebxsmlcukmywxjsvjuzi` (`0028`/`0029` cleared).
14. Deploy approved production Vercel release with verified production environment variables (`NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `CRON_SECRET`, automatic `VERCEL=1`).
15. Verify `GET /api/health` returns `200` and security headers (including HTTPS `Strict-Transport-Security`) are emitted.
16. Run non-destructive production booking, booking-pass (`no-store`/`404`/`429`), auth, and cron authorization smoke checks using isolated QA test fixtures (then clean up).
17. Monitor Supabase logs, Vercel runtime logs, notification outbox, and error telemetry.
18. Follow Section 5 recovery procedures (never restore `PUBLIC` privileges; roll forward narrow grants or revert app release artifact only if needed).
