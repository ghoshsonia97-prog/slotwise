-- ============================================================================
-- Migration 15: Restrict public.rls_auto_enable() Execution Privileges
--
-- Scope:
--   - Remediates Supabase Security Advisor 0028 (anon) and 0029 (authenticated)
--     warnings on the platform-managed event-trigger function
--     public.rls_auto_enable().
--   - Preserves the exact function definition, owner (postgres), and
--     ensure_rls event trigger without dropping or recreating either object.
--   - Guards cleanly with to_regprocedure() because local Supabase CLI images
--     omit the hosted platform's preinstalled public.rls_auto_enable() helper.
-- ============================================================================

do $$
begin
  if pg_catalog.to_regprocedure('public.rls_auto_enable()') is not null then
    revoke all on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end
$$;
