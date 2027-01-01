-- ============================================================================
-- Draft Staging-Only Non-Destructive Optimization Migration
-- Addresses Supabase Advisor findings on osnbqmlbvivqtsnwtlla:
--   1. Consolidates multiple permissive SELECT policies on public.subscription_plans
--      for role authenticated while keeping anon isolated from private.is_platform_admin().
--   2. Adds covering B-tree indexes for all 24 unindexed foreign keys in public.
-- NOTE: Held in supabase/drafts/ pending explicit owner authorization to apply
-- to staging (osnbqmlbvivqtsnwtlla) so supabase/migrations/ stays 30/30 synced.
-- ============================================================================

drop policy if exists subscription_plans_select_public on public.subscription_plans;
drop policy if exists subscription_plans_select_admin on public.subscription_plans;
drop policy if exists subscription_plans_select_authenticated on public.subscription_plans;

create policy subscription_plans_select_public
  on public.subscription_plans for select
  to anon
  using (is_active = true and is_public = true);

create policy subscription_plans_select_authenticated
  on public.subscription_plans for select
  to authenticated
  using (
    (is_active = true and is_public = true)
    or (select private.is_platform_admin())
  );

create index if not exists idx_appointments_business_service
  on public.appointments (business_id, service_id);
create index if not exists idx_appointments_business_staff
  on public.appointments (business_id, staff_id);
create index if not exists idx_business_payment_accounts_connected_by
  on public.business_payment_accounts (connected_by);
create index if not exists idx_business_referrals_created_by
  on public.business_referrals (created_by);
create index if not exists idx_business_subscriptions_last_override_by
  on public.business_subscriptions (last_override_by);
create index if not exists idx_business_subscriptions_pending_plan_id
  on public.business_subscriptions (pending_plan_id);
create index if not exists idx_owner_trial_history_first_trial_business_id
  on public.owner_trial_history (first_trial_business_id);
create index if not exists idx_payment_orders_business_appointment
  on public.payment_orders (business_id, appointment_id);
create index if not exists idx_payment_orders_business_account
  on public.payment_orders (business_id, payment_account_id);
create index if not exists idx_payment_refund_attempts_business_appointment
  on public.payment_refund_attempts (business_id, appointment_id);
create index if not exists idx_payment_refund_attempts_business_order
  on public.payment_refund_attempts (business_id, payment_order_id);
create index if not exists idx_payment_refund_attempts_requested_by
  on public.payment_refund_attempts (requested_by);
create index if not exists idx_platform_billing_settings_updated_by
  on public.platform_billing_settings (updated_by);
create index if not exists idx_queue_tickets_business_assigned_staff
  on public.queue_tickets (business_id, assigned_staff_id);
create index if not exists idx_queue_tickets_business_service
  on public.queue_tickets (business_id, service_id);
create index if not exists idx_queue_tickets_business_session
  on public.queue_tickets (business_id, session_id);
create index if not exists idx_referral_conversions_referred_owner_id
  on public.referral_conversions (referred_owner_id);
create index if not exists idx_staff_schedules_business_staff
  on public.staff_schedules (business_id, staff_id);
create index if not exists idx_staff_services_business_service
  on public.staff_services (business_id, service_id);
create index if not exists idx_staff_services_business_staff
  on public.staff_services (business_id, staff_id);
create index if not exists idx_staff_time_off_business_staff
  on public.staff_time_off (business_id, staff_id);
create index if not exists idx_subscription_invoices_plan_id
  on public.subscription_invoices (plan_id);
create index if not exists idx_subscription_invoices_subscription_id
  on public.subscription_invoices (subscription_id);
create index if not exists idx_subscription_payment_attempts_invoice_id
  on public.subscription_payment_attempts (invoice_id);
