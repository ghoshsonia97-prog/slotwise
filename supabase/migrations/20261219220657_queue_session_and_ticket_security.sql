-- ============================================================================
-- Migration 14B: Queue Session & Queue Ticket Security (Phase 1B-2 / SEC-M3)
--
-- Scope:
--   - Enforces universal queue_sessions transition matrix, closed_at CHECK
--     constraint, exact +1 sequence increment during normal issuance, closed
--     immutability, and trusted postgres-only maintenance GUC path.
--   - Revokes direct non-service INSERT on public.queue_tickets (preserving
--     public.issue_queue_ticket() and public.advance_queue_ticket()).
--   - Retains existing 23-column queue_tickets schema (skipped/no_show audit
--     events handled in audit_logs by future queue API routes).
--   - Enforces universal queue_tickets transition matrix, explicit reset of
--     called_at and assigned_staff_id when returning to waiting, active-staff
--     eligibility on assignment/call, and post-transition timestamp immutability.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Queue Sessions: closed_at CHECK + Exact +1 Sequence & State Guard
-- ----------------------------------------------------------------------------
alter table public.queue_sessions
  drop constraint if exists queue_sessions_closed_at_consistent;

alter table public.queue_sessions
  add constraint queue_sessions_closed_at_consistent
  check (
    (status = 'closed'::public.queue_session_status and closed_at is not null and closed_at >= opened_at)
    or (status <> 'closed'::public.queue_session_status and closed_at is null)
  );

create or replace function private.enforce_queue_session_protection()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_is_privileged_role boolean := current_user in ('service_role', 'postgres', 'supabase_admin');
  v_is_seq_maintenance boolean := current_user in ('postgres', 'supabase_admin')
    and pg_catalog.current_setting('app.allow_queue_seq_maintenance', true) = 'on';
  v_business_status text;
  v_old_status text;
  v_new_status text;
begin
  if not v_is_privileged_role then
    select b.status::text
    into v_business_status
    from public.businesses b
    where b.id = new.business_id;

    if v_business_status is distinct from 'active' then
      raise exception 'Business must be active to manage queue sessions'
        using errcode = '42501';
    end if;
  end if;

  if tg_op = 'INSERT' then
    if not v_is_seq_maintenance and new.last_ticket_seq <> 0 then
      raise exception 'Queue session sequence must initialize to zero'
        using errcode = '42501';
    end if;

    if not v_is_privileged_role
       and new.status not in ('open'::public.queue_session_status, 'paused'::public.queue_session_status) then
      raise exception 'New queue sessions must start as open or paused'
        using errcode = '22023';
    end if;

    if (new.status = 'closed'::public.queue_session_status and (new.closed_at is null or new.closed_at < new.opened_at))
       or (new.status <> 'closed'::public.queue_session_status and new.closed_at is not null) then
      raise exception 'Queue session closed_at violates status consistency'
        using errcode = '22023';
    end if;

    return new;
  end if;

  -- UPDATE: universal immutable identity fields
  if new.id is distinct from old.id
     or new.business_id is distinct from old.business_id
     or new.session_date is distinct from old.session_date
     or new.opened_at is distinct from old.opened_at then
    raise exception 'Queue session identity fields cannot be modified'
      using errcode = '42501';
  end if;

  v_old_status := old.status::text;
  v_new_status := new.status::text;

  -- Closed session immutability:
  --   authenticated & service_role: completely frozen
  --   postgres/supabase_admin with SET LOCAL maintenance GUC: ONLY last_ticket_seq may change
  if v_old_status = 'closed' then
    if not v_is_seq_maintenance then
      raise exception 'Closed queue sessions cannot be modified'
        using errcode = '42501';
    end if;

    if v_new_status <> 'closed'
       or new.closed_at is distinct from old.closed_at
       or (pg_catalog.to_jsonb(new) - 'last_ticket_seq') is distinct from (pg_catalog.to_jsonb(old) - 'last_ticket_seq') then
      raise exception 'Sequence maintenance cannot modify closed queue session fields other than last_ticket_seq'
        using errcode = '42501';
    end if;
  end if;

  -- Sequence enforcement
  if not v_is_privileged_role then
    if new.last_ticket_seq is distinct from old.last_ticket_seq then
      raise exception 'Insufficient privileges to modify queue session sequence'
        using errcode = '42501';
    end if;
  elsif not v_is_seq_maintenance and new.last_ticket_seq is distinct from old.last_ticket_seq then
    if not (
      v_old_status = 'open'
      and v_new_status = 'open'
      and new.last_ticket_seq = old.last_ticket_seq + 1
    ) then
      raise exception 'Queue session sequence may only increment by 1 while open'
        using errcode = '22023';
    end if;
  end if;

  if v_new_status = 'closed' then
    if new.closed_at is null or new.closed_at < old.opened_at then
      raise exception 'Closing a queue session requires closed_at >= opened_at'
        using errcode = '22023';
    end if;
  elsif new.closed_at is not null then
    raise exception 'closed_at must remain null while queue session is %', v_new_status
      using errcode = '22023';
  end if;

  if v_new_status is not distinct from v_old_status then
    return new;
  end if;

  case v_old_status
    when 'open' then
      if v_new_status not in ('paused', 'closed') then
        raise exception 'Invalid queue session transition from % to %', v_old_status, v_new_status
          using errcode = '22023';
      end if;
    when 'paused' then
      if v_new_status not in ('open', 'closed') then
        raise exception 'Invalid queue session transition from % to %', v_old_status, v_new_status
          using errcode = '22023';
      end if;
    when 'closed' then
      raise exception 'Closed queue session cannot transition to %', v_new_status
        using errcode = '22023';
    else
      raise exception 'Unsupported queue session transition from % to %', v_old_status, v_new_status
        using errcode = '22023';
  end case;

  return new;
end;
$$;

revoke all on function private.enforce_queue_session_protection() from public, anon;
grant execute on function private.enforce_queue_session_protection() to authenticated, service_role;

drop trigger if exists queue_sessions_enforce_protection on public.queue_sessions;
create trigger queue_sessions_enforce_protection
  before insert or update on public.queue_sessions
  for each row execute function private.enforce_queue_session_protection();

-- ----------------------------------------------------------------------------
-- 2. Queue Tickets: Revoke Direct INSERT + Transition & Timestamp Guard
-- ----------------------------------------------------------------------------
-- All tickets must be issued via public.issue_queue_ticket() (service_role).
revoke insert on table public.queue_tickets from public, anon, authenticated;
drop policy if exists queue_tickets_member_insert on public.queue_tickets;

create or replace function private.enforce_queue_ticket_protection()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_is_privileged_role boolean := current_user in ('service_role', 'postgres', 'supabase_admin');
  v_business_status text;
  v_old_status text := old.status::text;
  v_new_status text := new.status::text;
begin
  -- 1. Universal immutable identity, sequence, token, source, and join timestamp
  if new.id is distinct from old.id
     or new.business_id is distinct from old.business_id
     or new.session_id is distinct from old.session_id
     or new.service_id is distinct from old.service_id
     or new.ticket_seq is distinct from old.ticket_seq
     or new.ticket_number is distinct from old.ticket_number
     or new.public_token is distinct from old.public_token
     or new.source is distinct from old.source
     or new.joined_at is distinct from old.joined_at then
    raise exception 'Immutable queue ticket identity or sequence fields cannot be modified'
      using errcode = '42501';
  end if;

  -- 2. Authenticated-only business activity, terminal freeze, and customer PII protection
  if not v_is_privileged_role then
    select b.status::text
    into v_business_status
    from public.businesses b
    where b.id = old.business_id;

    if v_business_status is distinct from 'active' then
      raise exception 'Business must be active to update queue tickets'
        using errcode = '42501';
    end if;

    if v_old_status in ('completed', 'no_show', 'cancelled') then
      raise exception 'Terminal queue tickets cannot be modified'
        using errcode = '42501';
    end if;

    if new.appointment_id is distinct from old.appointment_id
       or new.customer_id is distinct from old.customer_id
       or new.customer_name is distinct from old.customer_name
       or new.customer_email is distinct from old.customer_email
       or new.customer_phone is distinct from old.customer_phone
       or new.estimated_duration_minutes is distinct from old.estimated_duration_minutes then
      raise exception 'Insufficient privileges to modify protected queue ticket customer or appointment fields'
        using errcode = '42501';
    end if;
  end if;

  -- 3. Universal staff eligibility check on assignment change or entering called with staff
  if (
       (new.assigned_staff_id is distinct from old.assigned_staff_id)
       or (v_new_status = 'called' and v_old_status <> 'called')
     )
     and new.assigned_staff_id is not null then
    if not exists (
      select 1
      from public.business_members bm
      where bm.id = new.assigned_staff_id
        and bm.business_id = old.business_id
        and bm.is_active = true
    ) then
      raise exception 'Assigned staff member must be active in this business'
        using errcode = '22023';
    end if;
  end if;

  -- 4. Universal status transition matrix (same-status updates permitted on active states)
  if v_new_status is distinct from v_old_status then
    case v_old_status
      when 'waiting' then
        if v_new_status not in ('called', 'serving', 'cancelled') then
          raise exception 'Invalid queue ticket transition from % to %', v_old_status, v_new_status
            using errcode = '22023';
        end if;
      when 'called' then
        if v_new_status not in ('waiting', 'serving', 'skipped', 'no_show', 'cancelled') then
          raise exception 'Invalid queue ticket transition from % to %', v_old_status, v_new_status
            using errcode = '22023';
        end if;
      when 'serving' then
        if v_new_status not in ('completed', 'cancelled') then
          raise exception 'Invalid queue ticket transition from % to %', v_old_status, v_new_status
            using errcode = '22023';
        end if;
      when 'skipped' then
        if v_new_status not in ('waiting', 'called', 'no_show', 'cancelled') then
          raise exception 'Invalid queue ticket transition from % to %', v_old_status, v_new_status
            using errcode = '22023';
        end if;
      when 'completed', 'no_show', 'cancelled' then
        raise exception 'Terminal queue ticket status % cannot transition to %', v_old_status, v_new_status
          using errcode = '22023';
      else
        raise exception 'Unsupported queue ticket transition from % to %', v_old_status, v_new_status
          using errcode = '22023';
    end case;
  end if;

  -- 5. Universal lifecycle invariants & post-transition timestamp immutability
  -- Explicit reset required when returning called/skipped -> waiting (and clean waiting state)
  if v_new_status = 'waiting' then
    if new.called_at is not null
       or new.assigned_staff_id is not null
       or new.serving_started_at is not null
       or new.completed_at is not null
       or new.cancelled_at is not null then
      raise exception 'Queue tickets in waiting status must clear assigned_staff_id and lifecycle timestamps'
        using errcode = '22023';
    end if;
  elsif v_new_status = 'called' and v_old_status <> 'called' then
    if new.called_at is null or new.called_at < coalesce(old.called_at, old.joined_at) then
      raise exception 'Transition into called requires called_at >= coalesce(old.called_at, joined_at)'
        using errcode = '22023';
    end if;
  elsif new.called_at is distinct from old.called_at then
    raise exception 'called_at is immutable outside transition into called or reset to waiting'
      using errcode = '42501';
  end if;

  if v_new_status = 'serving' and v_old_status <> 'serving' then
    if new.serving_started_at is null
       or new.serving_started_at < coalesce(new.called_at, old.joined_at) then
      raise exception 'Transition into serving requires serving_started_at >= coalesce(called_at, joined_at)'
        using errcode = '22023';
    end if;
  elsif new.serving_started_at is distinct from old.serving_started_at then
    raise exception 'serving_started_at is immutable outside transition into serving'
      using errcode = '42501';
  end if;

  if v_new_status = 'completed' and v_old_status <> 'completed' then
    if new.completed_at is null
       or new.serving_started_at is null
       or new.completed_at < new.serving_started_at then
      raise exception 'Transition into completed requires non-null serving_started_at and completed_at >= serving_started_at'
        using errcode = '22023';
    end if;
  elsif new.completed_at is distinct from old.completed_at then
    raise exception 'completed_at is immutable outside transition into completed'
      using errcode = '42501';
  end if;

  if v_new_status = 'no_show' and new.called_at is null then
    raise exception 'Transition into no_show requires prior called_at timestamp'
      using errcode = '22023';
  end if;

  if v_new_status = 'cancelled' and v_old_status <> 'cancelled' then
    if new.cancelled_at is null
       or new.cancelled_at < coalesce(new.serving_started_at, new.called_at, old.joined_at) then
      raise exception 'Transition into cancelled requires cancelled_at >= latest prior timestamp'
        using errcode = '22023';
    end if;
  elsif new.cancelled_at is distinct from old.cancelled_at then
    raise exception 'cancelled_at is immutable outside transition into cancelled'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_queue_ticket_protection() from public, anon;
grant execute on function private.enforce_queue_ticket_protection() to authenticated, service_role;

drop trigger if exists queue_tickets_enforce_protection on public.queue_tickets;
create trigger queue_tickets_enforce_protection
  before update on public.queue_tickets
  for each row execute function private.enforce_queue_ticket_protection();
