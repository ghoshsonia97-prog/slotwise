-- Migration 05: Transactional RPCs (double-booking prevention, atomic queue, analytics) & Realtime

-- 1. Atomic Appointment Booking RPC (called exclusively by validated server API via service_role)
create or replace function public.book_appointment(
  p_business_id uuid,
  p_service_id uuid,
  p_staff_id uuid, -- NULL = "First Available"
  p_customer_id uuid,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_start_at timestamptz,
  p_notes text default null
)
returns public.appointments
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_business public.businesses%rowtype;
  v_service public.services%rowtype;
  v_chosen_staff_id uuid;
  v_end_at timestamptz;
  v_blocked_start timestamptz;
  v_blocked_end timestamptz;
  v_local_start timestamp;
  v_local_end timestamp;
  v_local_date date;
  v_dow smallint;
  v_booking_code text;
  v_appointment public.appointments%rowtype;
begin
  select * into v_business
  from public.businesses b
  where b.id = p_business_id and b.status = 'active';

  if not found then
    raise exception 'Business not found or inactive' using errcode = 'P0002';
  end if;

  select * into v_service
  from public.services s
  where s.id = p_service_id
    and s.business_id = p_business_id
    and s.is_active = true;

  if not found then
    raise exception 'Service not found or inactive' using errcode = 'P0002';
  end if;

  if v_service.mode not in ('appointment_only', 'both') then
    raise exception 'Service does not accept scheduled appointments' using errcode = '22023';
  end if;

  v_end_at := p_start_at + make_interval(mins => v_service.duration_minutes);
  v_blocked_start := p_start_at - make_interval(mins => v_service.buffer_before_minutes);
  v_blocked_end := v_end_at + make_interval(mins => v_service.buffer_after_minutes);

  v_local_start := p_start_at at time zone v_business.timezone;
  v_local_end := v_end_at at time zone v_business.timezone;
  v_local_date := v_local_start::date;
  v_dow := extract(dow from v_local_start)::smallint;

  -- Enforce notice & advance booking window
  if p_start_at < now() + make_interval(mins => v_business.min_booking_notice_minutes) then
    raise exception 'Selected time violates minimum booking notice' using errcode = '22023';
  end if;

  if p_start_at > now() + make_interval(days => v_business.max_booking_advance_days) then
    raise exception 'Selected time exceeds maximum advance booking days' using errcode = '22023';
  end if;

  -- Ensure appointment starts and ends on the same local business day within operating hours & non-closure
  if v_local_end::date <> v_local_date then
    raise exception 'Appointment cannot cross midnight in business timezone' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.business_closures bc
    where bc.business_id = p_business_id and bc.closure_date = v_local_date
  ) then
    raise exception 'Business is closed on the selected date' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.business_hours bh
    where bh.business_id = p_business_id
      and bh.day_of_week = v_dow
      and bh.is_closed = false
      and v_local_start::time >= bh.open_time
      and v_local_end::time <= bh.close_time
  ) then
    raise exception 'Selected time falls outside business operating hours' using errcode = '22023';
  end if;

  -- Acquire deterministic advisory lock and resolve eligible staff
  if p_staff_id is not null then
    perform pg_advisory_xact_lock(hashtext(p_staff_id::text || ':' || v_local_date::text));

    select bm.id into v_chosen_staff_id
    from public.business_members bm
    join public.staff_services ss on ss.staff_id = bm.id and ss.business_id = bm.business_id
    where bm.id = p_staff_id
      and bm.business_id = p_business_id
      and bm.is_active = true
      and ss.service_id = p_service_id
      and exists (
        select 1 from public.staff_schedules sc
        where sc.business_id = p_business_id
          and sc.staff_id = bm.id
          and sc.day_of_week = v_dow
          and v_local_start::time >= sc.start_time
          and v_local_end::time <= sc.end_time
      )
      and not exists (
        select 1 from public.staff_time_off sto
        where sto.business_id = p_business_id
          and sto.staff_id = bm.id
          and tstzrange(sto.start_at, sto.end_at, '[)') && tstzrange(v_blocked_start, v_blocked_end, '[)')
      )
      and not exists (
        select 1 from public.appointments a
        where a.staff_id = bm.id
          and a.status in ('pending', 'confirmed', 'checked_in', 'in_progress')
          and tstzrange(a.blocked_start_at, a.blocked_end_at, '[)') && tstzrange(v_blocked_start, v_blocked_end, '[)')
      );
  else
    perform pg_advisory_xact_lock(hashtext('book:' || p_business_id::text || ':' || v_local_date::text));

    select bm.id into v_chosen_staff_id
    from public.business_members bm
    join public.staff_services ss on ss.staff_id = bm.id and ss.business_id = bm.business_id
    where bm.business_id = p_business_id
      and bm.is_active = true
      and ss.service_id = p_service_id
      and exists (
        select 1 from public.staff_schedules sc
        where sc.business_id = p_business_id
          and sc.staff_id = bm.id
          and sc.day_of_week = v_dow
          and v_local_start::time >= sc.start_time
          and v_local_end::time <= sc.end_time
      )
      and not exists (
        select 1 from public.staff_time_off sto
        where sto.business_id = p_business_id
          and sto.staff_id = bm.id
          and tstzrange(sto.start_at, sto.end_at, '[)') && tstzrange(v_blocked_start, v_blocked_end, '[)')
      )
      and not exists (
        select 1 from public.appointments a
        where a.staff_id = bm.id
          and a.status in ('pending', 'confirmed', 'checked_in', 'in_progress')
          and tstzrange(a.blocked_start_at, a.blocked_end_at, '[)') && tstzrange(v_blocked_start, v_blocked_end, '[)')
      )
    order by bm.id asc
    limit 1;
  end if;

  if v_chosen_staff_id is null then
    raise exception 'SLOT_CONFLICT: Selected time slot is unavailable' using errcode = '23P01';
  end if;

  v_booking_code := 'SW-' || upper(substr(encode(extensions.gen_random_bytes(4), 'hex'), 1, 6));

  insert into public.appointments (
    business_id,
    service_id,
    staff_id,
    customer_id,
    customer_name,
    customer_email,
    customer_phone,
    service_name_snapshot,
    price_snapshot,
    currency_snapshot,
    start_at,
    end_at,
    blocked_start_at,
    blocked_end_at,
    status,
    booking_code,
    notes
  )
  values (
    p_business_id,
    p_service_id,
    v_chosen_staff_id,
    p_customer_id,
    p_customer_name,
    p_customer_email,
    p_customer_phone,
    v_service.name,
    v_service.price,
    v_service.currency,
    p_start_at,
    v_end_at,
    v_blocked_start,
    v_blocked_end,
    'confirmed',
    v_booking_code,
    p_notes
  )
  returning * into v_appointment;

  if p_customer_id is not null then
    insert into public.notifications (user_id, business_id, type, title, body, action_url)
    values (
      p_customer_id,
      p_business_id,
      'booking_confirmed',
      'Appointment confirmed',
      format('%s at %s on %s', v_service.name, v_business.name, to_char(v_local_start, 'YYYY-MM-DD HH24:MI')),
      '/account'
    );
  end if;

  insert into public.notification_outbox (idempotency_key, recipient_email, template_name, payload)
  values (
    'booking_confirmed:' || v_appointment.id::text,
    p_customer_email,
    'booking_confirmed',
    jsonb_build_object(
      'appointmentId', v_appointment.id,
      'bookingCode', v_appointment.booking_code,
      'businessName', v_business.name,
      'serviceName', v_service.name,
      'startAt', v_appointment.start_at,
      'timezone', v_business.timezone
    )
  );

  return v_appointment;
end;
$$;

revoke all on function public.book_appointment(uuid, uuid, uuid, uuid, text, text, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.book_appointment(uuid, uuid, uuid, uuid, text, text, text, timestamptz, text) to service_role;

-- 2. Atomic Appointment Reschedule RPC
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

  select * into v_business from public.businesses b where b.id = v_apt.business_id and b.status = 'active';
  if not found then
    raise exception 'Business not active' using errcode = 'P0002';
  end if;

  select * into v_service from public.services s where s.id = v_apt.service_id;

  v_target_staff_id := coalesce(p_new_staff_id, v_apt.staff_id);
  v_new_end := p_new_start_at + make_interval(mins => v_service.duration_minutes);
  v_blocked_start := p_new_start_at - make_interval(mins => v_service.buffer_before_minutes);
  v_blocked_end := v_new_end + make_interval(mins => v_service.buffer_after_minutes);

  v_local_start := p_new_start_at at time zone v_business.timezone;
  v_local_end := v_new_end at time zone v_business.timezone;
  v_local_date := v_local_start::date;
  v_dow := extract(dow from v_local_start)::smallint;

  perform pg_advisory_xact_lock(hashtext(v_target_staff_id::text || ':' || v_local_date::text));

  if v_local_end::date <> v_local_date then
    raise exception 'Appointment cannot cross midnight in business timezone' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.business_closures bc
    where bc.business_id = v_business.id and bc.closure_date = v_local_date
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

  if not exists (
    select 1
    from public.business_members bm
    join public.staff_services ss on ss.staff_id = bm.id and ss.business_id = bm.business_id
    join public.staff_schedules sc on sc.staff_id = bm.id and sc.business_id = bm.business_id
    where bm.id = v_target_staff_id
      and bm.business_id = v_business.id
      and bm.is_active = true
      and ss.service_id = v_apt.service_id
      and sc.day_of_week = v_dow
      and v_local_start::time >= sc.start_time
      and v_local_end::time <= sc.end_time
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

  -- Exclusion constraint appointments_no_staff_overlap enforces zero overlap with other active bookings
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
    'booking_rescheduled:' || v_apt.id::text || ':' || extract(epoch from now())::bigint::text,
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

-- 3. Atomic Queue Ticket Issuance RPC
create or replace function public.issue_queue_ticket(
  p_business_id uuid,
  p_service_id uuid,
  p_customer_id uuid,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_source public.queue_source,
  p_appointment_id uuid default null,
  p_notes text default null
)
returns public.queue_tickets
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_business public.businesses%rowtype;
  v_service public.services%rowtype;
  v_session public.queue_sessions%rowtype;
  v_session_date date;
  v_next_seq integer;
  v_ticket_number text;
  v_priority integer;
  v_ticket public.queue_tickets%rowtype;
begin
  select * into v_business from public.businesses b where b.id = p_business_id and b.status = 'active';
  if not found then
    raise exception 'Business not found or inactive' using errcode = 'P0002';
  end if;

  if p_source in ('walk_in_qr', 'walk_in_online') and not v_business.walk_in_queue_enabled then
    raise exception 'Walk-in queue is disabled for this business' using errcode = '22023';
  end if;

  select * into v_service
  from public.services s
  where s.id = p_service_id and s.business_id = p_business_id and s.is_active = true;
  if not found then
    raise exception 'Service not found or inactive' using errcode = 'P0002';
  end if;

  if p_source <> 'appointment_checkin' and v_service.mode not in ('queue_only', 'both') then
    raise exception 'Service does not support walk-in queue tickets' using errcode = '22023';
  end if;

  v_session_date := (now() at time zone v_business.timezone)::date;

  insert into public.queue_sessions (business_id, session_date, status)
  values (p_business_id, v_session_date, 'open')
  on conflict (business_id, session_date) do nothing;

  select * into v_session
  from public.queue_sessions qs
  where qs.business_id = p_business_id and qs.session_date = v_session_date
  for update;

  if v_session.status <> 'open' then
    raise exception 'Queue session is currently %', v_session.status using errcode = '22023';
  end if;

  if v_business.max_daily_queue_size is not null and v_session.last_ticket_seq >= v_business.max_daily_queue_size then
    raise exception 'Daily queue capacity reached' using errcode = '22023';
  end if;

  update public.queue_sessions
  set last_ticket_seq = last_ticket_seq + 1
  where id = v_session.id
  returning last_ticket_seq into v_next_seq;

  v_ticket_number := v_service.queue_prefix || '-' || lpad(v_next_seq::text, 3, '0');
  v_priority := case
    when p_source = 'appointment_checkin' and v_business.prioritize_checked_in_appointments then 10
    else 0
  end;

  insert into public.queue_tickets (
    business_id,
    session_id,
    service_id,
    appointment_id,
    customer_id,
    customer_name,
    customer_email,
    customer_phone,
    ticket_seq,
    ticket_number,
    source,
    priority_score,
    status,
    estimated_duration_minutes,
    notes
  )
  values (
    p_business_id,
    v_session.id,
    p_service_id,
    p_appointment_id,
    p_customer_id,
    p_customer_name,
    p_customer_email,
    p_customer_phone,
    v_next_seq,
    v_ticket_number,
    p_source,
    v_priority,
    'waiting',
    v_service.duration_minutes,
    p_notes
  )
  returning * into v_ticket;

  if p_customer_id is not null then
    insert into public.notifications (user_id, business_id, type, title, body, action_url)
    values (
      p_customer_id,
      p_business_id,
      'queue_joined',
      'Queue ticket issued: ' || v_ticket_number,
      format('You joined the queue for %s at %s.', v_service.name, v_business.name),
      '/queue/' || v_ticket.public_token
    );
  end if;

  if p_customer_email is not null and char_length(trim(p_customer_email)) > 0 then
    insert into public.notification_outbox (idempotency_key, recipient_email, template_name, payload)
    values (
      'queue_joined:' || v_ticket.id::text,
      p_customer_email,
      'queue_joined',
      jsonb_build_object(
        'ticketNumber', v_ticket.ticket_number,
        'publicToken', v_ticket.public_token,
        'businessName', v_business.name,
        'serviceName', v_service.name
      )
    );
  end if;

  return v_ticket;
end;
$$;

revoke all on function public.issue_queue_ticket(uuid, uuid, uuid, text, text, text, public.queue_source, uuid, text) from public, anon, authenticated;
grant execute on function public.issue_queue_ticket(uuid, uuid, uuid, text, text, text, public.queue_source, uuid, text) to service_role;

-- 4. Atomic Call-Next Queue Advancement RPC (FOR UPDATE SKIP LOCKED)
create or replace function public.advance_queue_ticket(
  p_business_id uuid,
  p_staff_id uuid,
  p_service_id uuid default null
)
returns public.queue_tickets
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_business public.businesses%rowtype;
  v_session_id uuid;
  v_ticket public.queue_tickets%rowtype;
begin
  select * into v_business from public.businesses b where b.id = p_business_id;
  if not found then
    raise exception 'Business not found' using errcode = 'P0002';
  end if;

  if not exists (
    select 1 from public.business_members bm
    where bm.id = p_staff_id
      and bm.business_id = p_business_id
      and bm.is_active = true
  ) then
    raise exception 'Staff member not found or inactive for this business' using errcode = '22023';
  end if;

  select qs.id into v_session_id
  from public.queue_sessions qs
  where qs.business_id = p_business_id
    and qs.session_date = (now() at time zone v_business.timezone)::date;

  if v_session_id is null then
    return null;
  end if;

  select qt.* into v_ticket
  from public.queue_tickets qt
  where qt.session_id = v_session_id
    and qt.business_id = p_business_id
    and qt.status = 'waiting'
    and (p_service_id is null or qt.service_id = p_service_id)
  order by qt.priority_score desc, qt.joined_at asc
  for update skip locked
  limit 1;

  if not found then
    return null;
  end if;

  update public.queue_tickets
  set
    status = 'called',
    assigned_staff_id = p_staff_id,
    called_at = now()
  where id = v_ticket.id
  returning * into v_ticket;

  if v_ticket.customer_id is not null then
    insert into public.notifications (user_id, business_id, type, title, body, action_url)
    values (
      v_ticket.customer_id,
      p_business_id,
      'queue_called',
      'Your turn: Ticket ' || v_ticket.ticket_number,
      format('Please proceed to your service counter at %s.', v_business.name),
      '/queue/' || v_ticket.public_token
    );
  end if;

  if v_ticket.customer_email is not null and char_length(trim(v_ticket.customer_email)) > 0 then
    insert into public.notification_outbox (idempotency_key, recipient_email, template_name, payload)
    values (
      'queue_called:' || v_ticket.id::text || ':' || extract(epoch from v_ticket.called_at)::bigint::text,
      v_ticket.customer_email,
      'queue_called',
      jsonb_build_object(
        'ticketNumber', v_ticket.ticket_number,
        'publicToken', v_ticket.public_token,
        'businessName', v_business.name
      )
    );
  end if;

  return v_ticket;
end;
$$;

revoke all on function public.advance_queue_ticket(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.advance_queue_ticket(uuid, uuid, uuid) to service_role;

-- 5. Deterministic SQL Business Analytics RPC (SECURITY INVOKER, RLS enforced)
create or replace function public.analytics_business_summary(
  p_business_id uuid,
  p_start_date date,
  p_end_date date,
  p_service_id uuid default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
stable
as $$
declare
  v_tz text;
  v_result jsonb;
begin
  if not private.is_business_member(p_business_id) and not private.is_platform_admin() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  select b.timezone into v_tz from public.businesses b where b.id = p_business_id;
  if v_tz is null then
    raise exception 'Business not found' using errcode = 'P0002';
  end if;

  with apt_window as (
    select
      a.*,
      (a.start_at at time zone v_tz)::date as local_date,
      extract(hour from (a.start_at at time zone v_tz))::int as local_hour
    from public.appointments a
    where a.business_id = p_business_id
      and (a.start_at at time zone v_tz)::date between p_start_date and p_end_date
      and (p_service_id is null or a.service_id = p_service_id)
  ),
  queue_window as (
    select
      qt.*,
      (qt.joined_at at time zone v_tz)::date as local_date
    from public.queue_tickets qt
    where qt.business_id = p_business_id
      and (qt.joined_at at time zone v_tz)::date between p_start_date and p_end_date
      and (p_service_id is null or qt.service_id = p_service_id)
  )
  select jsonb_build_object(
    'kpis', jsonb_build_object(
      'totalAppointments', (select count(*) from apt_window),
      'completedAppointments', (select count(*) from apt_window where status = 'completed'),
      'cancelledAppointments', (select count(*) from apt_window where status = 'cancelled'),
      'noShowAppointments', (select count(*) from apt_window where status = 'no_show'),
      'totalQueueTickets', (select count(*) from queue_window),
      'avgWaitMinutes', (
        select coalesce(round(avg(extract(epoch from (coalesce(serving_started_at, called_at) - joined_at)) / 60.0)::numeric, 1), 0)
        from queue_window
        where coalesce(serving_started_at, called_at) is not null
      ),
      'completedRevenue', case
        when private.is_business_owner(p_business_id) or private.is_platform_admin() then (
          select coalesce(sum(price_snapshot), 0)
          from apt_window
          where status = 'completed'
        )
        else null
      end
    ),
    'dailySeries', coalesce((
      select jsonb_agg(row_to_json(d) order by d.date)
      from (
        select
          local_date as date,
          count(*) filter (where status = 'completed') as completed,
          count(*) filter (where status = 'cancelled') as cancelled,
          count(*) filter (where status = 'no_show') as no_show,
          count(*) as total
        from apt_window
        group by local_date
      ) d
    ), '[]'::jsonb),
    'hourlyDistribution', coalesce((
      select jsonb_agg(row_to_json(h) order by h.hour)
      from (
        select local_hour as hour, count(*) as count
        from apt_window
        group by local_hour
      ) h
    ), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;

revoke all on function public.analytics_business_summary(uuid, date, date, uuid) from public, anon;
grant execute on function public.analytics_business_summary(uuid, date, date, uuid) to authenticated;

-- 6. Enable Supabase Realtime publication for live queue & in-app notifications
alter publication supabase_realtime add table public.queue_tickets;
alter publication supabase_realtime add table public.queue_sessions;
alter publication supabase_realtime add table public.notifications;
