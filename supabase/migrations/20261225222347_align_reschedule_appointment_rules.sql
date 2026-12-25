-- ============================================================================
-- Migration: Align reschedule_appointment scheduling rules with book_appointment
--
-- Safety guarantees:
--   - Forward-only DDL (replaces function body via CREATE OR REPLACE FUNCTION
--     preserving exact signature, return type, security invoker, and
--     service_role-only EXECUTE privileges).
--   - Aligns staff_services and staff_schedules fallback semantics with
--     book_appointment() and /api/v1/businesses/[businessId]/availability:
--       * When staff_services has no assignments for the service, any active
--         business member is eligible.
--       * When a staff member has no rows in staff_schedules for the business,
--         eligibility falls back to business_hours.
--   - Adds minimum booking notice and maximum advance booking checks consistent
--     with book_appointment().
--   - Preserves canonical hold-reap lock order (appointments -> payment_orders),
--     advisory transaction locking, explicit overlap guard, and outbox enqueue.
-- ============================================================================

create or replace function public.reschedule_appointment(
  p_appointment_id uuid,
  p_new_start_at timestamptz,
  p_new_staff_id uuid default null
)
returns public.appointments
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_apt public.appointments%rowtype;
  v_business public.businesses%rowtype;
  v_service public.services%rowtype;
  v_target_staff_id uuid;
  v_new_end timestamptz;
  v_blocked_start timestamptz;
  v_blocked_end timestamptz;
  v_local_start timestamp;
  v_local_end timestamp;
  v_local_date date;
  v_dow smallint;
  v_has_service_staff boolean;
begin
  select * into v_apt
  from public.appointments a
  where a.id = p_appointment_id
  for update;

  if not found then
    raise exception 'Appointment not found' using errcode = 'P0002';
  end if;

  if v_apt.status not in ('pending', 'confirmed') then
    raise exception 'Only pending or confirmed appointments can be rescheduled' using errcode = '22023';
  end if;

  select * into v_business
  from public.businesses b
  where b.id = v_apt.business_id
    and b.status = 'active';

  if not found then
    raise exception 'Business not active' using errcode = 'P0002';
  end if;

  select * into v_service
  from public.services s
  where s.id = v_apt.service_id
    and s.business_id = v_business.id;

  if not found then
    raise exception 'Service not found' using errcode = 'P0002';
  end if;

  v_target_staff_id := coalesce(p_new_staff_id, v_apt.staff_id);
  v_new_end := p_new_start_at + make_interval(mins => v_service.duration_minutes);
  v_blocked_start := p_new_start_at - make_interval(mins => v_service.buffer_before_minutes);
  v_blocked_end := v_new_end + make_interval(mins => v_service.buffer_after_minutes);

  v_local_start := p_new_start_at at time zone v_business.timezone;
  v_local_end := v_new_end at time zone v_business.timezone;
  v_local_date := v_local_start::date;
  v_dow := extract(dow from v_local_start)::smallint;

  if p_new_start_at < now() + make_interval(mins => v_business.min_booking_notice_minutes) then
    raise exception 'Selected time violates minimum booking notice' using errcode = '22023';
  end if;

  if p_new_start_at > now() + make_interval(days => v_business.max_booking_advance_days) then
    raise exception 'Selected time exceeds maximum advance booking days' using errcode = '22023';
  end if;

  if v_local_end::date <> v_local_date then
    raise exception 'Appointment cannot cross midnight in business timezone' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.business_closures bc
    where bc.business_id = v_business.id
      and bc.closure_date = v_local_date
  ) then
    raise exception 'Business is closed on the selected date' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.business_hours bh
    where bh.business_id = v_business.id
      and bh.day_of_week = v_dow
      and bh.is_closed = false
      and v_local_start::time >= bh.open_time
      and v_local_end::time <= bh.close_time
  ) then
    raise exception 'Selected time falls outside business operating hours' using errcode = '22023';
  end if;

  select exists (
    select 1 from public.staff_services ss
    where ss.business_id = v_business.id
      and ss.service_id = v_apt.service_id
  ) into v_has_service_staff;

  perform pg_advisory_xact_lock(hashtext(v_target_staff_id::text || ':' || v_local_date::text));

  if not exists (
    select 1
    from public.business_members bm
    where bm.id = v_target_staff_id
      and bm.business_id = v_business.id
      and bm.is_active = true
      and (
        not v_has_service_staff
        or exists (
          select 1 from public.staff_services ss
          where ss.business_id = v_business.id
            and ss.staff_id = bm.id
            and ss.service_id = v_apt.service_id
        )
      )
      and (
        not exists (
          select 1 from public.staff_schedules sc0
          where sc0.business_id = v_business.id
            and sc0.staff_id = bm.id
        )
        or exists (
          select 1 from public.staff_schedules sc
          where sc.business_id = v_business.id
            and sc.staff_id = bm.id
            and sc.day_of_week = v_dow
            and v_local_start::time >= sc.start_time
            and v_local_end::time <= sc.end_time
        )
      )
  ) then
    raise exception 'Staff member unavailable during selected shift' using errcode = '23P01';
  end if;

  if exists (
    select 1 from public.staff_time_off sto
    where sto.business_id = v_business.id
      and sto.staff_id = v_target_staff_id
      and tstzrange(sto.start_at, sto.end_at, '[)') && tstzrange(v_blocked_start, v_blocked_end, '[)')
  ) then
    raise exception 'Staff member has scheduled time off' using errcode = '23P01';
  end if;

  -- Reap expired pending_payment holds before checking appointments_no_staff_overlap
  with expired_rows as (
    select a.id
    from public.appointments a
    where a.business_id = v_business.id
      and a.status = 'pending_payment'
      and a.payment_expires_at is not null
      and a.payment_expires_at <= now()
    order by a.id
    for update skip locked
  ),
  upd_apts as (
    update public.appointments a
    set
      status = 'cancelled',
      cancellation_reason = 'Payment session expired',
      cancelled_at = now()
    from expired_rows er
    where a.id = er.id
    returning a.id
  ),
  locked_orders as (
    select po.id
    from public.payment_orders po
    join upd_apts ua on ua.id = po.appointment_id
    where po.status in ('creating_order', 'created')
    order by po.id
    for update
  )
  update public.payment_orders po
  set status = 'expired'
  from locked_orders lo
  where po.id = lo.id;

  if exists (
    select 1 from public.appointments a
    where a.id <> v_apt.id
      and a.staff_id = v_target_staff_id
      and a.status in ('pending_payment', 'pending', 'confirmed', 'checked_in', 'in_progress')
      and tstzrange(a.blocked_start_at, a.blocked_end_at, '[)') && tstzrange(v_blocked_start, v_blocked_end, '[)')
  ) then
    raise exception 'SLOT_CONFLICT: Selected time slot conflicts with an existing appointment' using errcode = '23P01';
  end if;

  update public.appointments
  set
    staff_id = v_target_staff_id,
    start_at = p_new_start_at,
    end_at = v_new_end,
    blocked_start_at = v_blocked_start,
    blocked_end_at = v_blocked_end
  where id = v_apt.id
  returning * into v_apt;

  insert into public.notification_outbox (idempotency_key, recipient_email, template_name, payload)
  values (
    'booking_rescheduled:' || v_apt.id::text || ':' || to_char(clock_timestamp() at time zone 'UTC', 'YYYYMMDDHH24MISSUS'),
    v_apt.customer_email,
    'booking_rescheduled',
    jsonb_build_object(
      'appointmentId', v_apt.id,
      'bookingCode', v_apt.booking_code,
      'businessName', v_business.name,
      'serviceName', v_apt.service_name_snapshot,
      'startAt', v_apt.start_at,
      'timezone', v_business.timezone
    )
  );

  return v_apt;
end;
$$;

revoke all on function public.reschedule_appointment(uuid, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.reschedule_appointment(uuid, timestamptz, uuid) to service_role;
