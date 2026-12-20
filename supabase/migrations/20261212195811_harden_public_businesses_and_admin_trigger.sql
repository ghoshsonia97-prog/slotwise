-- Migration 10: Harden public.businesses column exposure & fix service_role trigger short-circuit

-- 1. Fix private schema & protect_business_admin_fields() for service_role updates
-- Keep SECURITY INVOKER while short-circuiting privileged backend roles cleanly
-- before evaluating private.is_platform_admin().
grant usage on schema private to service_role;
grant execute on function private.is_platform_admin() to authenticated, service_role;
grant execute on function private.is_business_owner(uuid) to authenticated, service_role;
grant execute on function private.is_business_member(uuid) to authenticated, service_role;
revoke all on function private.protect_business_admin_fields() from public, anon;
grant execute on function private.protect_business_admin_fields() to authenticated, service_role;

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

-- 2. Create dedicated active-only public projection table (strictly the 25 approved public columns)
-- Prevents anon and unrelated authenticated users from querying owner_id, approved_by,
-- notification preferences, or internal configuration columns via /rest/v1/businesses.
create table if not exists public.business_public_profiles (
  id uuid primary key references public.businesses(id) on delete cascade,
  category_id uuid,
  name text not null,
  slug text not null unique,
  description text,
  phone text,
  email text,
  address_line1 text,
  city text,
  state text,
  postal_code text,
  country text,
  timezone text not null,
  logo_url text,
  slot_interval_minutes integer not null,
  min_booking_notice_minutes integer not null,
  max_booking_advance_days integer not null,
  cancellation_cutoff_minutes integer not null,
  checkin_window_before_minutes integer not null,
  checkin_grace_after_minutes integer not null,
  walk_in_queue_enabled boolean not null,
  prioritize_checked_in_appointments boolean not null,
  require_account_for_booking boolean not null,
  cover_image_url text,
  auto_confirm_bookings boolean not null
);

create index if not exists business_public_profiles_category_idx
  on public.business_public_profiles (category_id)
  where category_id is not null;

alter table public.business_public_profiles enable row level security;

revoke all on table public.business_public_profiles from public, anon, authenticated;
grant select on table public.business_public_profiles to anon, authenticated;
grant select, insert, update, delete on table public.business_public_profiles to service_role;

drop policy if exists business_public_profiles_select_public on public.business_public_profiles;
create policy business_public_profiles_select_public
  on public.business_public_profiles for select
  to anon, authenticated
  using (true);

-- Trigger to keep public.business_public_profiles synchronized with active businesses only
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

  if new.status = 'active'::public.business_status then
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

drop trigger if exists businesses_sync_public_profile on public.businesses;
create trigger businesses_sync_public_profile
  after insert or update or delete on public.businesses
  for each row execute function private.sync_business_public_profile();

-- Backfill existing active businesses without altering existing records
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
select
  b.id,
  b.category_id,
  b.name,
  b.slug,
  b.description,
  b.phone,
  b.email,
  b.address_line1,
  b.city,
  b.state,
  b.postal_code,
  b.country,
  b.timezone,
  b.logo_url,
  b.slot_interval_minutes,
  b.min_booking_notice_minutes,
  b.max_booking_advance_days,
  b.cancellation_cutoff_minutes,
  b.checkin_window_before_minutes,
  b.checkin_grace_after_minutes,
  b.walk_in_queue_enabled,
  b.prioritize_checked_in_appointments,
  b.require_account_for_booking,
  b.cover_image_url,
  b.auto_confirm_bookings
from public.businesses b
where b.status = 'active'::public.business_status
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

-- 3. Repoint security_invoker views to public.business_public_profiles
create or replace view public.public_businesses
with (security_invoker = true)
as
select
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
from public.business_public_profiles;

grant select on public.public_businesses to anon, authenticated;

create or replace view public.public_business_staff
with (security_invoker = true)
as
select
  bm.id,
  bm.business_id,
  bm.display_name,
  bm.job_title,
  bm.counter_label,
  bm.is_accepting_queue
from public.business_members bm
join public.business_public_profiles b on b.id = bm.business_id
where bm.is_active = true;

grant select on public.public_business_staff to anon, authenticated;

-- 4. Repoint dependent public RLS policies from public.businesses to public.business_public_profiles
drop policy if exists business_hours_select_anon on public.business_hours;
create policy business_hours_select_anon
  on public.business_hours for select
  to anon
  using (
    exists (
      select 1 from public.business_public_profiles b
      where b.id = business_id
    )
  );

drop policy if exists business_hours_select_authenticated on public.business_hours;
create policy business_hours_select_authenticated
  on public.business_hours for select
  to authenticated
  using (
    exists (
      select 1 from public.business_public_profiles b
      where b.id = business_id
    )
    or (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

drop policy if exists business_closures_select_anon on public.business_closures;
create policy business_closures_select_anon
  on public.business_closures for select
  to anon
  using (
    exists (
      select 1 from public.business_public_profiles b
      where b.id = business_id
    )
  );

drop policy if exists business_closures_select_authenticated on public.business_closures;
create policy business_closures_select_authenticated
  on public.business_closures for select
  to authenticated
  using (
    exists (
      select 1 from public.business_public_profiles b
      where b.id = business_id
    )
    or (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

drop policy if exists business_members_select_anon_active on public.business_members;
create policy business_members_select_anon_active
  on public.business_members for select
  to anon
  using (
    is_active = true
    and exists (
      select 1 from public.business_public_profiles b
      where b.id = business_id
    )
  );

drop policy if exists business_members_select_authenticated on public.business_members;
create policy business_members_select_authenticated
  on public.business_members for select
  to authenticated
  using (
    (
      is_active = true
      and exists (
        select 1 from public.business_public_profiles b
        where b.id = business_id
      )
    )
    or (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

drop policy if exists staff_schedules_select_anon on public.staff_schedules;
create policy staff_schedules_select_anon
  on public.staff_schedules for select
  to anon
  using (
    exists (
      select 1
      from public.business_public_profiles b
      join public.business_members bm on bm.business_id = b.id
      where b.id = staff_schedules.business_id
        and bm.id = staff_schedules.staff_id
        and bm.is_active = true
    )
  );

drop policy if exists staff_schedules_select_authenticated on public.staff_schedules;
create policy staff_schedules_select_authenticated
  on public.staff_schedules for select
  to authenticated
  using (
    exists (
      select 1
      from public.business_public_profiles b
      join public.business_members bm on bm.business_id = b.id
      where b.id = staff_schedules.business_id
        and bm.id = staff_schedules.staff_id
        and bm.is_active = true
    )
    or (select private.is_business_member(staff_schedules.business_id))
    or (select private.is_platform_admin())
  );

drop policy if exists services_select_anon on public.services;
create policy services_select_anon
  on public.services for select
  to anon
  using (
    is_active = true
    and exists (
      select 1 from public.business_public_profiles b
      where b.id = business_id
    )
  );

drop policy if exists services_select_authenticated on public.services;
create policy services_select_authenticated
  on public.services for select
  to authenticated
  using (
    (
      is_active = true
      and exists (
        select 1 from public.business_public_profiles b
        where b.id = business_id
      )
    )
    or (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

drop policy if exists staff_services_select_anon on public.staff_services;
create policy staff_services_select_anon
  on public.staff_services for select
  to anon
  using (
    exists (
      select 1
      from public.business_public_profiles b
      join public.services s on s.id = staff_services.service_id and s.business_id = b.id
      join public.business_members bm on bm.id = staff_services.staff_id and bm.business_id = b.id
      where b.id = staff_services.business_id
        and s.is_active = true
        and bm.is_active = true
    )
  );

drop policy if exists staff_services_select_authenticated on public.staff_services;
create policy staff_services_select_authenticated
  on public.staff_services for select
  to authenticated
  using (
    exists (
      select 1
      from public.business_public_profiles b
      join public.services s on s.id = staff_services.service_id and s.business_id = b.id
      join public.business_members bm on bm.id = staff_services.staff_id and bm.business_id = b.id
      where b.id = staff_services.business_id
        and s.is_active = true
        and bm.is_active = true
    )
    or (select private.is_business_member(staff_services.business_id))
    or (select private.is_platform_admin())
  );

drop policy if exists queue_sessions_select_anon on public.queue_sessions;
create policy queue_sessions_select_anon
  on public.queue_sessions for select
  to anon
  using (
    status in ('open', 'paused')
    and exists (
      select 1 from public.business_public_profiles b
      where b.id = business_id
    )
  );

drop policy if exists queue_sessions_select_authenticated on public.queue_sessions;
create policy queue_sessions_select_authenticated
  on public.queue_sessions for select
  to authenticated
  using (
    (
      status in ('open', 'paused')
      and exists (
        select 1 from public.business_public_profiles b
        where b.id = business_id
      )
    )
    or (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

-- 5. Lock down direct table SELECT on public.businesses
-- Anon receives zero direct privileges on public.businesses.
-- Authenticated users may only select businesses they own, belong to, or admin.
revoke all on table public.businesses from anon;
drop policy if exists businesses_select_anon on public.businesses;

drop policy if exists businesses_select_authenticated on public.businesses;
create policy businesses_select_authenticated
  on public.businesses for select
  to authenticated
  using (
    owner_id = (select auth.uid())
    or (select private.is_business_member(id))
    or (select private.is_platform_admin())
  );
