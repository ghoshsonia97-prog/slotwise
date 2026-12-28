-- Phase 2S: Harden legacy public sequence privileges
-- Forward-only migration. Preserves sequence ownership, identity definitions,
-- and service_role USAGE/SELECT/UPDATE while revoking PUBLIC, anon, and authenticated.
--
-- Rollback consideration:
--   To revert cleanly, execute GRANT SELECT, USAGE, UPDATE ON SEQUENCE ... TO
--   anon, authenticated for any table that later introduces direct client INSERTs.

begin;

revoke all on sequence public.audit_logs_id_seq from public, anon, authenticated;
grant usage, select, update on sequence public.audit_logs_id_seq to service_role;

revoke all on sequence public.notification_outbox_id_seq from public, anon, authenticated;
grant usage, select, update on sequence public.notification_outbox_id_seq to service_role;

revoke all on sequence public.notification_delivery_logs_id_seq from public, anon, authenticated;
grant usage, select, update on sequence public.notification_delivery_logs_id_seq to service_role;

revoke all on sequence public.notifications_id_seq from public, anon, authenticated;
grant usage, select, update on sequence public.notifications_id_seq to service_role;

commit;
