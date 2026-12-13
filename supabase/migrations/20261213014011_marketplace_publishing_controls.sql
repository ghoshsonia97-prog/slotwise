-- Migration 11: Owner-controlled marketplace publishing (is_published)

-- 1. Add is_published column (new registrations default false; backfill existing active storefronts to true)
alter table public.businesses
  add column if not exists is_published boolean not null default false;

update public.businesses
set is_published = true
where status = 'active'::public.business_status;

create index if not exists businesses_status_published_idx
  on public.businesses (status, is_published);

-- 2. Prevent owners from inserting a business pre-marked as published
drop policy if exists businesses_insert_owner on public.businesses;
create policy businesses_insert_owner
  on public.businesses for insert
  to authenticated
  with check (
    owner_id = (select auth.uid())
    and status = 'pending_verification'
    and is_published = false
    and approved_at is null
    and approved_by is null
  );

-- 3. Guard trigger: prevent unauthorized status/ownership edits and enforce active-only publishing invariant
create or replace function private.protect_business_admin_fields()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user in ('service_role', 'postgres', 'supabase_admin') then
    return new;
  end if;

  if new.is_published = true
     and new.status <> 'active'::public.business_status then
    raise exception 'Only verified active businesses can be published to the marketplace'
      using errcode = '42501';
  end if;

  if not private.is_platform_admin() then
    if new.status is distinct from old.status
       or new.approved_at is distinct from old.approved_at
       or new.approved_by is distinct from old.approved_by
       or new.owner_id is distinct from old.owner_id then
      raise exception 'Insufficient privileges to modify protected business status or ownership fields'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

-- 4. Update public projection sync trigger: require BOTH status = 'active' AND is_published = true
create or replace function private.sync_business_public_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    delete from public.business_public_profiles where id = old.id;
    return old;
  end if;

  if new.status = 'active'::public.business_status and new.is_published = true then
    insert into public.business_public_profiles (
      id,
      category_id,
      name,
      slug,
      description,
      phone,
      email,
      address_line1,
      city,
      state,
      postal_code,
      country,
      timezone,
      logo_url,
      slot_interval_minutes,
      min_booking_notice_minutes,
      max_booking_advance_days,
      cancellation_cutoff_minutes,
      checkin_window_before_minutes,
      checkin_grace_after_minutes,
      walk_in_queue_enabled,
      prioritize_checked_in_appointments,
      require_account_for_booking,
      cover_image_url,
      auto_confirm_bookings
    )
    values (
      new.id,
      new.category_id,
      new.name,
      new.slug,
      new.description,
      new.phone,
      new.email,
      new.address_line1,
      new.city,
      new.state,
      new.postal_code,
      new.country,
      new.timezone,
      new.logo_url,
      new.slot_interval_minutes,
      new.min_booking_notice_minutes,
      new.max_booking_advance_days,
      new.cancellation_cutoff_minutes,
      new.checkin_window_before_minutes,
      new.checkin_grace_after_minutes,
      new.walk_in_queue_enabled,
      new.prioritize_checked_in_appointments,
      new.require_account_for_booking,
      new.cover_image_url,
      new.auto_confirm_bookings
    )
    on conflict (id) do update
    set
      category_id = excluded.category_id,
      name = excluded.name,
      slug = excluded.slug,
      description = excluded.description,
      phone = excluded.phone,
      email = excluded.email,
      address_line1 = excluded.address_line1,
      city = excluded.city,
      state = excluded.state,
      postal_code = excluded.postal_code,
      country = excluded.country,
      timezone = excluded.timezone,
      logo_url = excluded.logo_url,
      slot_interval_minutes = excluded.slot_interval_minutes,
      min_booking_notice_minutes = excluded.min_booking_notice_minutes,
      max_booking_advance_days = excluded.max_booking_advance_days,
      cancellation_cutoff_minutes = excluded.cancellation_cutoff_minutes,
      checkin_window_before_minutes = excluded.checkin_window_before_minutes,
      checkin_grace_after_minutes = excluded.checkin_grace_after_minutes,
      walk_in_queue_enabled = excluded.walk_in_queue_enabled,
      prioritize_checked_in_appointments = excluded.prioritize_checked_in_appointments,
      require_account_for_booking = excluded.require_account_for_booking,
      cover_image_url = excluded.cover_image_url,
      auto_confirm_bookings = excluded.auto_confirm_bookings;
  else
    delete from public.business_public_profiles where id = new.id;
  end if;

  return new;
end;
$$;

revoke all on function private.sync_business_public_profile() from public, anon, authenticated;

-- Reconcile projection table to remove any active-but-unpublished rows
delete from public.business_public_profiles p
where not exists (
  select 1
  from public.businesses b
  where b.id = p.id
    and b.status = 'active'::public.business_status
    and b.is_published = true
);

-- 5. Preserve exact book_appointment RPC and require b.is_published = true
create or replace function public.book_appointment(
  p_business_id uuid,
  p_service_id uuid,
  p_staff_id uuid,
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
  v_initial_status public.appointment_status;
  v_has_service_staff boolean;
  v_appointment public.appointments%rowtype;
begin
  select * into v_business
  from public.businesses b
  where b.id = p_business_id
    and b.status = 'active'
    and b.is_published = true;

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

  if p_start_at < now() + make_interval(mins => v_business.min_booking_notice_minutes) then
    raise exception 'Selected time violates minimum booking notice' using errcode = '22023';
  end if;

  if p_start_at > now() + make_interval(days => v_business.max_booking_advance_days) then
    raise exception 'Selected time exceeds maximum advance booking days' using errcode = '22023';
  end if;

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

  select exists (
    select 1 from public.staff_services ss
    where ss.business_id = p_business_id
      and ss.service_id = p_service_id
  ) into v_has_service_staff;

  if p_staff_id is not null then
    perform pg_advisory_xact_lock(hashtext(p_staff_id::text || ':' || v_local_date::text));

    select bm.id into v_chosen_staff_id
    from public.business_members bm
    where bm.id = p_staff_id
      and bm.business_id = p_business_id
      and bm.is_active = true
      and (
        not v_has_service_staff
        or exists (
          select 1 from public.staff_services ss
          where ss.business_id = p_business_id
            and ss.staff_id = bm.id
            and ss.service_id = p_service_id
        )
      )
      and (
        not exists (
          select 1 from public.staff_schedules sc0
          where sc0.business_id = p_business_id
            and sc0.staff_id = bm.id
        )
        or exists (
          select 1 from public.staff_schedules sc
          where sc.business_id = p_business_id
            and sc.staff_id = bm.id
            and sc.day_of_week = v_dow
            and v_local_start::time >= sc.start_time
            and v_local_end::time <= sc.end_time
        )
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
    where bm.business_id = p_business_id
      and bm.is_active = true
      and (
        not v_has_service_staff
        or exists (
          select 1 from public.staff_services ss
          where ss.business_id = p_business_id
            and ss.staff_id = bm.id
            and ss.service_id = p_service_id
        )
      )
      and (
        not exists (
          select 1 from public.staff_schedules sc0
          where sc0.business_id = p_business_id
            and sc0.staff_id = bm.id
        )
        or exists (
          select 1 from public.staff_schedules sc
          where sc.business_id = p_business_id
            and sc.staff_id = bm.id
            and sc.day_of_week = v_dow
            and v_local_start::time >= sc.start_time
            and v_local_end::time <= sc.end_time
        )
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
  v_initial_status := case
    when v_business.auto_confirm_bookings then 'confirmed'::public.appointment_status
    else 'pending'::public.appointment_status
  end;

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
    v_initial_status,
    v_booking_code,
    p_notes
  )
  returning * into v_appointment;

  if p_customer_id is not null then
    insert into public.notifications (user_id, business_id, type, title, body, action_url)
    values (
      p_customer_id,
      p_business_id,
      case when v_business.auto_confirm_bookings then 'booking_confirmed' else 'booking_requested' end,
      case when v_business.auto_confirm_bookings then 'Appointment confirmed' else 'Booking request received' end,
      format('%s at %s on %s', v_service.name, v_business.name, to_char(v_local_start, 'YYYY-MM-DD HH24:MI')),
      '/account'
    );
  end if;

  insert into public.notification_outbox (idempotency_key, recipient_email, template_name, payload)
  values (
    'booking_created:' || v_appointment.id::text,
    p_customer_email,
    case when v_business.auto_confirm_bookings then 'booking_confirmed' else 'booking_requested' end,
    jsonb_build_object(
      'appointmentId', v_appointment.id,
      'bookingCode', v_appointment.booking_code,
      'status', v_appointment.status,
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
