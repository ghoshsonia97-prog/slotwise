-- ============================================================================
-- Migration 12: Database-Level Appointment Status & Immutability Protection
-- Phase A2: Security hardening compatible with deployed Migrations 01-11 and
-- future payment migrations (12A/12B).
--
-- IMPORTANT:
--   - Does NOT reference 'pending_payment' as an enum literal so this migration
--     executes safely before Migration 12A adds that enum value.
--   - Does NOT modify existing table data or drop/cascade any tables.
-- ============================================================================

-- 1. Revoke direct INSERT access on public.appointments from non-service roles
--    and drop the legacy member INSERT policy. Appointments must be created
--    exclusively via validated service_role booking RPCs (e.g., book_appointment).
revoke insert on table public.appointments from public, anon, authenticated;
drop policy if exists appointments_member_insert on public.appointments;

-- 2. BEFORE UPDATE trigger function enforcing valid status transitions,
--    active business requirement, and immutable reservation/financial fields.
--    Uses SECURITY INVOKER so current_user preserves caller identity
--    ('authenticated' vs 'service_role' / 'postgres' / 'supabase_admin').
create or replace function private.enforce_appointment_status_transition()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_old_status text := old.status::text;
  v_new_status text := new.status::text;
  v_is_privileged_role boolean := current_user in ('service_role', 'postgres', 'supabase_admin');
  v_business_status text;
begin
  if not v_is_privileged_role then
    -- Require parent business to remain active for authenticated operational updates.
    select b.status::text
    into v_business_status
    from public.businesses b
    where b.id = old.business_id;

    if v_business_status is distinct from 'active' then
      raise exception 'Business must be active to update appointments'
        using errcode = '42501';
    end if;

    -- Part A: Terminal appointments are completely immutable for authenticated callers
    -- (blocks same-status note, timestamp, and reason edits as well as status changes).
    if v_old_status in ('completed', 'cancelled', 'no_show') then
      raise exception 'Terminal appointments cannot be modified'
        using errcode = '42501';
    end if;

    -- Forward compatibility: authenticated callers may never enter or exit pending_payment.
    if v_old_status = 'pending_payment' or v_new_status = 'pending_payment' then
      raise exception 'Pending-payment appointments can only transition through verified payment or expiry'
        using errcode = '42501';
    end if;

    -- Protect immutable appointment identity, customer, schedule, snapshot, and pass fields.
    if new.id is distinct from old.id
       or new.business_id is distinct from old.business_id
       or new.service_id is distinct from old.service_id
       or new.staff_id is distinct from old.staff_id
       or new.customer_id is distinct from old.customer_id
       or new.customer_name is distinct from old.customer_name
       or new.customer_email is distinct from old.customer_email
       or new.customer_phone is distinct from old.customer_phone
       or new.service_name_snapshot is distinct from old.service_name_snapshot
       or new.price_snapshot is distinct from old.price_snapshot
       or new.currency_snapshot is distinct from old.currency_snapshot
       or new.start_at is distinct from old.start_at
       or new.end_at is distinct from old.end_at
       or new.blocked_start_at is distinct from old.blocked_start_at
       or new.blocked_end_at is distinct from old.blocked_end_at
       or new.booking_code is distinct from old.booking_code
       or new.checkin_token is distinct from old.checkin_token
       or new.created_at is distinct from old.created_at then
      raise exception 'Insufficient privileges to modify immutable appointment fields'
        using errcode = '42501';
    end if;

    -- Part B: Enforce lifecycle timestamp and cancellation metadata integrity.
    if new.checked_in_at is distinct from old.checked_in_at
       and (
         v_new_status <> 'checked_in'
         or v_old_status = 'checked_in'
         or new.checked_in_at is null
       ) then
      raise exception 'checked_in_at may only be set when transitioning into checked_in'
        using errcode = '42501';
    end if;

    if new.started_at is distinct from old.started_at
       and (
         v_new_status <> 'in_progress'
         or v_old_status = 'in_progress'
         or new.started_at is null
       ) then
      raise exception 'started_at may only be set when transitioning into in_progress'
        using errcode = '42501';
    end if;

    if new.completed_at is distinct from old.completed_at
       and (
         v_new_status <> 'completed'
         or v_old_status = 'completed'
         or new.completed_at is null
       ) then
      raise exception 'completed_at may only be set when transitioning into completed'
        using errcode = '42501';
    end if;

    if new.cancelled_at is distinct from old.cancelled_at
       and (
         v_new_status <> 'cancelled'
         or v_old_status = 'cancelled'
         or new.cancelled_at is null
       ) then
      raise exception 'cancelled_at may only be set when transitioning into cancelled'
        using errcode = '42501';
    end if;

    if new.cancellation_reason is distinct from old.cancellation_reason
       and (
         v_new_status <> 'cancelled'
         or v_old_status = 'cancelled'
       ) then
      raise exception 'cancellation_reason may only be set when transitioning into cancelled'
        using errcode = '42501';
    end if;

    if new.cancelled_by is distinct from old.cancelled_by then
      if v_new_status <> 'cancelled' or v_old_status = 'cancelled' then
        raise exception 'cancelled_by may only be set when transitioning into cancelled'
          using errcode = '42501';
      end if;
      if new.cancelled_by is not null and new.cancelled_by is distinct from auth.uid() then
        raise exception 'cancelled_by must match the authenticated actor'
          using errcode = '42501';
      end if;
    end if;
  end if;

  -- Preserve non-status updates (e.g., notes edits or reschedule_appointment staff/time changes).
  if v_new_status is not distinct from v_old_status then
    return new;
  end if;

  -- Enforce canonical status transition matrix for all roles.
  case v_old_status
    when 'pending_payment' then
      if not v_is_privileged_role or v_new_status not in ('pending', 'confirmed', 'cancelled') then
        raise exception 'Invalid appointment status transition from % to %', v_old_status, v_new_status
          using errcode = '22023';
      end if;
    when 'pending' then
      if v_new_status not in ('confirmed', 'cancelled', 'no_show') then
        raise exception 'Invalid appointment status transition from % to %', v_old_status, v_new_status
          using errcode = '22023';
      end if;
    when 'confirmed' then
      if v_new_status not in ('checked_in', 'completed', 'cancelled', 'no_show') then
        raise exception 'Invalid appointment status transition from % to %', v_old_status, v_new_status
          using errcode = '22023';
      end if;
    when 'checked_in' then
      if v_new_status not in ('in_progress', 'completed', 'cancelled') then
        raise exception 'Invalid appointment status transition from % to %', v_old_status, v_new_status
          using errcode = '22023';
      end if;
    when 'in_progress' then
      if v_new_status not in ('completed', 'cancelled') then
        raise exception 'Invalid appointment status transition from % to %', v_old_status, v_new_status
          using errcode = '22023';
      end if;
    when 'completed', 'cancelled', 'no_show' then
      raise exception 'Terminal appointment status % cannot transition to %', v_old_status, v_new_status
        using errcode = '22023';
    else
      raise exception 'Unsupported appointment status transition from % to %', v_old_status, v_new_status
        using errcode = '22023';
  end case;

  return new;
end;
$$;

revoke all on function private.enforce_appointment_status_transition() from public, anon;
grant execute on function private.enforce_appointment_status_transition() to authenticated, service_role;

drop trigger if exists appointments_enforce_status_transition on public.appointments;
create trigger appointments_enforce_status_transition
  before update on public.appointments
  for each row execute function private.enforce_appointment_status_transition();
