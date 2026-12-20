-- Migration 09: Explicit service_role grants for notification_delivery_logs
revoke all on table public.notification_delivery_logs from public, anon, authenticated;
grant select, insert, update, delete on table public.notification_delivery_logs to service_role;
grant usage, select on all sequences in schema public to service_role;
