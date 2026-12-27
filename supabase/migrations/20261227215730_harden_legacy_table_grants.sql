-- Phase 2L Draft 2: Harden legacy public table privileges (K-02)
-- Forward-only draft migration. Do NOT apply without explicit authorization.
--
-- Purpose:
--   Strip legacy Supabase default table grants (INSERT/UPDATE/DELETE/REFERENCES/
--   TRIGGER) from anon and authenticated where unnecessary, aligning older tables
--   with the explicit least-privilege grant pattern used in later migrations.
--   All active RLS policies and service_role RPC/cron operations remain intact.
--
-- Rollback consideration:
--   Each table below can be restored individually with targeted GRANT statements
--   if a future feature adds direct client/SSR queries for a revoked privilege.

begin;

-- 1. Strictly server-only tables (zero anon or authenticated Data API access)
revoke all on table public.business_secrets from public, anon, authenticated;
grant select, insert, update, delete on table public.business_secrets to service_role;

revoke all on table public.notification_outbox from public, anon, authenticated;
grant select, insert, update, delete on table public.notification_outbox to service_role;

revoke all on table public.notification_delivery_logs from public, anon, authenticated;
grant select, insert, update, delete on table public.notification_delivery_logs to service_role;

-- 2. Audit logs: writes via service_role only; reads via authenticated Owner/Admin RLS
revoke all on table public.audit_logs from public, anon, authenticated;
grant select on table public.audit_logs to authenticated;
grant select, insert, update, delete on table public.audit_logs to service_role;

-- 3. Appointments: guest & paid bookings insert via service_role RPCs only;
--    authenticated members can read/update under RLS and triggers.
revoke all on table public.appointments from public, anon, authenticated;
grant select, update on table public.appointments to authenticated;
grant select, insert, update, delete on table public.appointments to service_role;

-- 4. Notifications: authenticated users read own notifications and update read flags only
revoke all on table public.notifications from public, anon, authenticated;
grant select on table public.notifications to authenticated;
grant update (is_read, read_at) on table public.notifications to authenticated;
grant select, insert, update, delete on table public.notifications to service_role;

-- 5. Profiles: authenticated users read/update own row (admin reads via RLS/service_role)
revoke all on table public.profiles from public, anon, authenticated;
grant select, update on table public.profiles to authenticated;
grant select, insert, update, delete on table public.profiles to service_role;

-- 6. Public-readable storefront/catalog tables (anon = SELECT only; authenticated = active RLS DML)
revoke all on table public.categories from public, anon, authenticated;
grant select on table public.categories to anon;
grant select, insert, update, delete on table public.categories to authenticated;
grant select, insert, update, delete on table public.categories to service_role;

revoke all on table public.business_hours from public, anon, authenticated;
grant select on table public.business_hours to anon;
grant select, insert, update, delete on table public.business_hours to authenticated;
grant select, insert, update, delete on table public.business_hours to service_role;

revoke all on table public.business_closures from public, anon, authenticated;
grant select on table public.business_closures to anon;
grant select, insert, update, delete on table public.business_closures to authenticated;
grant select, insert, update, delete on table public.business_closures to service_role;

revoke all on table public.services from public, anon, authenticated;
grant select on table public.services to anon;
grant select, insert, update, delete on table public.services to authenticated;
grant select, insert, update, delete on table public.services to service_role;

revoke all on table public.staff_schedules from public, anon, authenticated;
grant select on table public.staff_schedules to anon;
grant select, insert, update, delete on table public.staff_schedules to authenticated;
grant select, insert, update, delete on table public.staff_schedules to service_role;

revoke all on table public.staff_services from public, anon, authenticated;
grant select on table public.staff_services to anon;
grant select, insert, update, delete on table public.staff_services to authenticated;
grant select, insert, update, delete on table public.staff_services to service_role;

-- 7. Queue & team tables (strip unintended anon DML/REFERENCES/TRIGGER)
revoke all on table public.queue_sessions from public, anon, authenticated;
grant select on table public.queue_sessions to anon;
grant select, insert, update on table public.queue_sessions to authenticated;
grant select, insert, update, delete on table public.queue_sessions to service_role;

revoke all on table public.queue_tickets from public, anon, authenticated;
grant select, update on table public.queue_tickets to authenticated;
grant select, insert, update, delete on table public.queue_tickets to service_role;

revoke all on table public.staff_invites from public, anon, authenticated;
grant select, insert, update, delete on table public.staff_invites to authenticated;
grant select, insert, update, delete on table public.staff_invites to service_role;

revoke all on table public.staff_time_off from public, anon, authenticated;
grant select, insert, update, delete on table public.staff_time_off to authenticated;
grant select, insert, update, delete on table public.staff_time_off to service_role;

revoke all on table public.businesses from public, anon, authenticated;
grant select, insert, update, delete on table public.businesses to authenticated;
grant select, insert, update, delete on table public.businesses to service_role;

revoke all on table public.business_members from public, anon, authenticated;
grant select, update, delete on table public.business_members to authenticated;
grant select, insert, update, delete on table public.business_members to service_role;

-- 8. Public views (read-only)
revoke all on table public.public_businesses from public, anon, authenticated;
grant select on table public.public_businesses to anon, authenticated;
grant select on table public.public_businesses to service_role;

revoke all on table public.public_business_staff from public, anon, authenticated;
grant select on table public.public_business_staff to anon, authenticated;
grant select on table public.public_business_staff to service_role;

commit;
