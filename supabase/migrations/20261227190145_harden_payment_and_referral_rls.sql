-- ============================================================================
-- Migration: Harden payment_orders, payment_refund_attempts, and business_referrals SELECT RLS
-- Phase 2G Remediation:
--   Restricts business-scoped SELECT access on financial/payment/referral ledgers
--   from general active members (Staff included) to active business Owners only,
--   matching the Next.js API owner-only authorization boundary.
-- Preserved boundaries:
--   - Customer self-access on payment_orders and payment_refund_attempts
--   - Platform administrator visibility across permitted tables
--   - Existing column-level SELECT grants (failure_reason remains excluded from authenticated)
--   - Existing write deny posture (no INSERT/UPDATE/DELETE client policies)
-- ============================================================================

begin;

-- 1. payment_orders: Owner, Platform Admin, or Customer owning the appointment
drop policy if exists payment_orders_select_authorized on public.payment_orders;
create policy payment_orders_select_authorized
  on public.payment_orders for select
  to authenticated
  using (
    (select private.is_business_owner(business_id))
    or (select private.is_platform_admin())
    or exists (
      select 1 from public.appointments a
      where a.id = payment_orders.appointment_id
        and a.customer_id = (select auth.uid())
    )
  );

-- 2. payment_refund_attempts: Owner, Platform Admin, or Customer owning the appointment
drop policy if exists payment_refund_attempts_select_authorized on public.payment_refund_attempts;
create policy payment_refund_attempts_select_authorized
  on public.payment_refund_attempts for select
  to authenticated
  using (
    (select private.is_business_owner(business_id))
    or (select private.is_platform_admin())
    or exists (
      select 1 from public.appointments a
      where a.id = payment_refund_attempts.appointment_id
        and a.customer_id = (select auth.uid())
    )
  );

-- 3. business_referrals: Owner or Platform Admin only (Staff denied direct SELECT)
drop policy if exists business_referrals_select_authorized on public.business_referrals;
create policy business_referrals_select_authorized
  on public.business_referrals for select
  to authenticated
  using (
    (select private.is_business_owner(business_id))
    or (select private.is_platform_admin())
  );

commit;
