-- ============================================================================
-- Migration 16: Restrict Private Trigger Function Execution Privileges
--
-- Scope:
--   - Removes default PUBLIC (and anon/authenticated/service_role) EXECUTE
--     privileges from the four internal private.* trigger functions created in
--     Migration 03 whose pg_proc.proacl was previously NULL:
--       1. private.handle_new_user()
--       2. private.on_business_created()
--       3. private.prevent_sole_owner_removal()
--       4. private.set_updated_at()
--   - Preserves exact function definitions, ownership (postgres), search_path,
--     and all bound triggers without dropping or recreating any trigger or
--     function. PostgreSQL invokes bound triggers via pg_trigger.tgfoid
--     without requiring runtime EXECUTE privileges for DML callers.
--   - Leaves schema private USAGE and RLS helper grants unchanged.
-- ============================================================================

do $$
begin
  if pg_catalog.to_regprocedure('private.handle_new_user()') is not null then
    revoke all on function private.handle_new_user() from public, anon, authenticated, service_role;
  end if;

  if pg_catalog.to_regprocedure('private.on_business_created()') is not null then
    revoke all on function private.on_business_created() from public, anon, authenticated, service_role;
  end if;

  if pg_catalog.to_regprocedure('private.prevent_sole_owner_removal()') is not null then
    revoke all on function private.prevent_sole_owner_removal() from public, anon, authenticated, service_role;
  end if;

  if pg_catalog.to_regprocedure('private.set_updated_at()') is not null then
    revoke all on function private.set_updated_at() from public, anon, authenticated, service_role;
  end if;
end
$$;
