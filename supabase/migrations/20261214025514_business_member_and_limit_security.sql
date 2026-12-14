-- ============================================================================
-- Migration 14A: Business Media Validation, Pending Cap, Member Role Security,
--                and Public Staff Projection Synchronization (Phase 1B-2)
--
-- Scope:
--   - Pending business registration limit (3 pending per owner; INSERT/UPDATE)
--     with 2-argument pg_advisory_xact_lock and service_role bypass.
--   - SEC-M4: Exact Supabase Storage origin, bucket, and business-path media
--     validation using private.platform_config (least privilege).
--   - SEC-L4: Preserve complete Migration 11 protect_business_admin_fields()
--     and enforce active-only publishing check invariant.
--   - SEC-M1: Restrict direct owner INSERT into business_members (favoring
--     staff_invites / controlled service_role acceptance), lock immutable columns,
--     and prevent unauthorized role escalation.
--   - SEC-M2: Materialized public.business_public_staff projection table,
--     deadlock-free READ COMMITTED sync triggers, repointed RLS policies, and
--     lockdown of public.business_members.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Pending Business Cap Trigger (INSERT + UPDATE + Ownership Transfer)
-- ----------------------------------------------------------------------------
create or replace function private.enforce_pending_business_limit()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_should_check boolean := false;
  v_pending_count integer;
begin
  if current_user in ('service_role', 'postgres', 'supabase_admin') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    v_should_check := (new.status = 'pending_verification'::public.business_status);
  elsif tg_op = 'UPDATE' then
    v_should_check := (
      new.status = 'pending_verification'::public.business_status
      and (
        old.status is distinct from 'pending_verification'::public.business_status
        or new.owner_id is distinct from old.owner_id
      )
    );
  end if;

  if v_should_check then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('biz_pending'),
      pg_catalog.hashtext(new.owner_id::text)
    );

    if tg_op = 'INSERT' then
      select count(*)::integer
      into v_pending_count
      from public.businesses b
      where b.owner_id = new.owner_id
        and b.status = 'pending_verification'::public.business_status;
    else
      select count(*)::integer
      into v_pending_count
      from public.businesses b
      where b.owner_id = new.owner_id
        and b.status = 'pending_verification'::public.business_status
        and b.id <> old.id;
    end if;

    if v_pending_count >= 3 then
      raise exception 'PENDING_BUSINESS_LIMIT: Maximum pending business registrations reached'
        using errcode = 'P0001';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_pending_business_limit() from public, anon;
grant execute on function private.enforce_pending_business_limit() to authenticated, service_role;

-- Named with _z_ so authorization (businesses_protect_admin_fields) and static
-- validation (businesses_validate_media_urls) execute first on UPDATE/INSERT.
drop trigger if exists businesses_enforce_pending_limit on public.businesses;
drop trigger if exists businesses_z_enforce_pending_limit on public.businesses;
create trigger businesses_z_enforce_pending_limit
  before insert or update on public.businesses
  for each row execute function private.enforce_pending_business_limit();

-- ----------------------------------------------------------------------------
-- 2. SEC-M4: Locked Storage Origin Config & Media URL Validation
-- ----------------------------------------------------------------------------
create table if not exists private.platform_config (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

alter table private.platform_config enable row level security;

revoke all on table private.platform_config from public, anon, authenticated, service_role;

insert into private.platform_config (key, value)
values ('storage_origin', 'https://ebxsmlcukmywxjsvjuzi.supabase.co')
on conflict (key) do nothing;

create or replace function private.is_valid_business_media_url(
  p_url text,
  p_business_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
stable
as $$
declare
  v_storage_origin text;
  v_prefix text;
  v_filename text;
begin
  if p_url is null then
    return true;
  end if;

  select pc.value
  into v_storage_origin
  from private.platform_config pc
  where pc.key = 'storage_origin';

  if v_storage_origin is null or char_length(trim(v_storage_origin)) = 0 then
    raise exception 'Business media validation failed: storage_origin is not configured'
      using errcode = '55000';
  end if;

  v_prefix := rtrim(trim(v_storage_origin), '/')
    || '/storage/v1/object/public/business-logos/'
    || p_business_id::text
    || '/';

  if left(p_url, char_length(v_prefix)) <> v_prefix then
    return false;
  end if;

  v_filename := substr(p_url, char_length(v_prefix) + 1);

  return v_filename ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
    and v_filename !~ '\.\.';
end;
$$;

revoke all on function private.is_valid_business_media_url(text, uuid) from public, anon, authenticated, service_role;

create or replace function private.validate_business_media_urls()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if not private.is_valid_business_media_url(new.logo_url, new.id) then
      raise exception 'Invalid business logo_url: must match configured business-logos storage path'
        using errcode = '22023';
    end if;

    if not private.is_valid_business_media_url(new.cover_image_url, new.id) then
      raise exception 'Invalid business cover_image_url: must match configured business-logos storage path'
        using errcode = '22023';
    end if;
  elsif tg_op = 'UPDATE' then
    if new.logo_url is distinct from old.logo_url
       and not private.is_valid_business_media_url(new.logo_url, new.id) then
      raise exception 'Invalid business logo_url: must match configured business-logos storage path'
        using errcode = '22023';
    end if;

    if new.cover_image_url is distinct from old.cover_image_url
       and not private.is_valid_business_media_url(new.cover_image_url, new.id) then
      raise exception 'Invalid business cover_image_url: must match configured business-logos storage path'
        using errcode = '22023';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.validate_business_media_urls() from public, anon, authenticated, service_role;

drop trigger if exists businesses_validate_media_urls on public.businesses;
create trigger businesses_validate_media_urls
  before insert or update on public.businesses
  for each row execute function private.validate_business_media_urls();

-- ----------------------------------------------------------------------------
-- 3. SEC-L4: Complete Migration 11 protect_business_admin_fields() + Check
-- ----------------------------------------------------------------------------
create or replace function private.protect_business_admin_fields()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user in ('service_role', 'postgres', 'supabase_admin') then
    if new.status <> 'active'::public.business_status
       and new.status is distinct from old.status
       and old.is_published = true
       and new.is_published = true then
      new.is_published := false;
    end if;

    if new.is_published = true
       and new.status <> 'active'::public.business_status then
      raise exception 'Only verified active businesses can be published to the marketplace'
        using errcode = '42501';
    end if;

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

  if new.is_published = true
     and new.status <> 'active'::public.business_status then
    raise exception 'Only verified active businesses can be published to the marketplace'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

update public.businesses
set is_published = false
where is_published = true
  and status <> 'active'::public.business_status;

alter table public.businesses
  drop constraint if exists businesses_published_requires_active;

alter table public.businesses
  add constraint businesses_published_requires_active
  check (not is_published or status = 'active'::public.business_status);

-- ----------------------------------------------------------------------------
-- 4. SEC-M1: Restrict Direct Owner INSERT & Protect business_members Fields
-- ----------------------------------------------------------------------------
-- Direct INSERT on public.business_members is restricted to privileged backend
-- flows (private.on_business_created() and controlled service_role / staff_invites
-- acceptance). Owners cannot attach arbitrary user_ids without invitation.
revoke insert on table public.business_members from public, anon, authenticated;
drop policy if exists business_members_owner_insert on public.business_members;

create or replace function private.protect_business_member_fields()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_business_status text;
  v_business_owner_id uuid;
  v_is_admin boolean;
begin
  -- Universal invariant: membership rows are tenant-scoped and never move between businesses
  if tg_op = 'UPDATE' and new.business_id is distinct from old.business_id then
    raise exception 'Business membership cannot move to another business'
      using errcode = '42501';
  end if;

  -- Allows service_role APIs and postgres-owned SECURITY DEFINER functions
  -- (private.on_business_created() and future staff_invites acceptance).
  if current_user in ('service_role', 'postgres', 'supabase_admin') then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    raise exception 'Direct membership insertion requires invitation acceptance'
      using errcode = '42501';
  end if;

  v_is_admin := private.is_platform_admin();

  if tg_op = 'DELETE' then
    if not v_is_admin then
      select b.status::text, b.owner_id
      into v_business_status, v_business_owner_id
      from public.businesses b
      where b.id = old.business_id;

      if v_business_status not in ('pending_verification', 'active') then
        raise exception 'Cannot remove members while business status is %', coalesce(v_business_status, 'missing')
          using errcode = '42501';
      end if;

      if old.user_id = v_business_owner_id then
        raise exception 'Primary business owner membership cannot be deleted'
          using errcode = '42501';
      end if;
    end if;

    return old;
  end if;

  -- UPDATE: immutable identity, user binding, and creation timestamp for authenticated callers
  if new.id is distinct from old.id
     or new.user_id is distinct from old.user_id
     or new.created_at is distinct from old.created_at then
    raise exception 'Insufficient privileges to modify immutable business membership fields'
      using errcode = '42501';
  end if;

  if not v_is_admin then
    select b.status::text, b.owner_id
    into v_business_status, v_business_owner_id
    from public.businesses b
    where b.id = old.business_id;

    if v_business_status not in ('pending_verification', 'active') then
      raise exception 'Cannot modify members while business status is %', coalesce(v_business_status, 'missing')
        using errcode = '42501';
    end if;

    if new.role is distinct from old.role then
      raise exception 'Insufficient privileges to modify business membership role'
        using errcode = '42501';
    end if;

    if old.user_id = v_business_owner_id and new.is_active = false then
      raise exception 'Primary business owner membership cannot be deactivated'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.protect_business_member_fields() from public, anon;
grant execute on function private.protect_business_member_fields() to authenticated, service_role;

drop trigger if exists business_members_protect_fields on public.business_members;
create trigger business_members_protect_fields
  before insert or update or delete on public.business_members
  for each row execute function private.protect_business_member_fields();

-- ----------------------------------------------------------------------------
-- 5. SEC-M2: Projection Tables Locked Down + Deadlock-Free Sync + View + RLS
-- ----------------------------------------------------------------------------
revoke insert, update, delete on table public.business_public_profiles from public, anon, authenticated, service_role;

create table if not exists public.business_public_staff (
  id uuid primary key references public.business_members(id) on delete cascade,
  business_id uuid not null references public.business_public_profiles(id) on delete cascade,
  display_name text not null,
  job_title text,
  counter_label text,
  is_accepting_queue boolean not null
);

create index if not exists business_public_staff_business_id_idx
  on public.business_public_staff (business_id);

alter table public.business_public_staff enable row level security;

revoke all on table public.business_public_staff from public, anon, authenticated, service_role;
grant select on table public.business_public_staff to anon, authenticated, service_role;

drop policy if exists business_public_staff_select_public on public.business_public_staff;
create policy business_public_staff_select_public
  on public.business_public_staff for select
  to anon, authenticated
  using (true);

create or replace function private.sync_business_public_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- DELETE never acquires L_pub(B), preventing cascade-vs-member deadlocks.
  if tg_op = 'DELETE' then
    delete from public.business_public_profiles where id = old.id;
    return old;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('pub_staff_sync'),
    pg_catalog.hashtext(new.id::text)
  );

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

create or replace function private.sync_business_public_staff_from_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_first_id uuid;
  v_second_id uuid;
begin
  if tg_op = 'DELETE' then
    delete from public.business_public_staff where id = old.id;
    return old;
  end if;

  if tg_op = 'INSERT' then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('pub_staff_sync'),
      pg_catalog.hashtext(new.business_id::text)
    );
  elsif old.business_id is distinct from new.business_id then
    v_first_id := least(old.business_id, new.business_id);
    v_second_id := greatest(old.business_id, new.business_id);
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('pub_staff_sync'),
      pg_catalog.hashtext(v_first_id::text)
    );
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('pub_staff_sync'),
      pg_catalog.hashtext(v_second_id::text)
    );
    delete from public.business_public_staff where id = old.id;
  else
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('pub_staff_sync'),
      pg_catalog.hashtext(new.business_id::text)
    );
  end if;

  if new.is_active = true
     and exists (
       select 1
       from public.businesses b
       join public.business_public_profiles bpp on bpp.id = b.id
       where b.id = new.business_id
         and b.status = 'active'::public.business_status
         and b.is_published = true
     ) then
    insert into public.business_public_staff (
      id,
      business_id,
      display_name,
      job_title,
      counter_label,
      is_accepting_queue
    )
    values (
      new.id,
      new.business_id,
      new.display_name,
      new.job_title,
      new.counter_label,
      new.is_accepting_queue
    )
    on conflict (id) do update
    set
      business_id = excluded.business_id,
      display_name = excluded.display_name,
      job_title = excluded.job_title,
      counter_label = excluded.counter_label,
      is_accepting_queue = excluded.is_accepting_queue;
  else
    delete from public.business_public_staff where id = new.id;
  end if;

  return new;
end;
$$;

revoke all on function private.sync_business_public_staff_from_member() from public, anon, authenticated;

drop trigger if exists business_members_sync_public_staff on public.business_members;
create trigger business_members_sync_public_staff
  after insert or update or delete on public.business_members
  for each row execute function private.sync_business_public_staff_from_member();

create or replace function private.sync_business_public_staff_from_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    delete from public.business_public_staff where business_id = old.id;
    return old;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('pub_staff_sync'),
    pg_catalog.hashtext(new.id::text)
  );

  if not exists (
    select 1
    from public.businesses b
    where b.id = new.id
      and b.status = 'active'::public.business_status
      and b.is_published = true
  ) then
    delete from public.business_public_staff where business_id = new.id;
    return new;
  end if;

  insert into public.business_public_staff (
    id,
    business_id,
    display_name,
    job_title,
    counter_label,
    is_accepting_queue
  )
  select
    bm.id,
    bm.business_id,
    bm.display_name,
    bm.job_title,
    bm.counter_label,
    bm.is_accepting_queue
  from public.business_members bm
  where bm.business_id = new.id
    and bm.is_active = true
  for key share of bm
  on conflict (id) do update
  set
    business_id = excluded.business_id,
    display_name = excluded.display_name,
    job_title = excluded.job_title,
    counter_label = excluded.counter_label,
    is_accepting_queue = excluded.is_accepting_queue;

  return new;
end;
$$;

revoke all on function private.sync_business_public_staff_from_profile() from public, anon, authenticated;

drop trigger if exists business_public_profiles_sync_staff on public.business_public_profiles;
create trigger business_public_profiles_sync_staff
  after insert or delete on public.business_public_profiles
  for each row execute function private.sync_business_public_staff_from_profile();

-- Reconcile both projection tables cleanly against public.businesses
delete from public.business_public_profiles bpp
where not exists (
  select 1
  from public.businesses b
  where b.id = bpp.id
    and b.status = 'active'::public.business_status
    and b.is_published = true
);

insert into public.business_public_staff (
  id,
  business_id,
  display_name,
  job_title,
  counter_label,
  is_accepting_queue
)
select
  bm.id,
  bm.business_id,
  bm.display_name,
  bm.job_title,
  bm.counter_label,
  bm.is_accepting_queue
from public.business_members bm
join public.businesses b on b.id = bm.business_id
join public.business_public_profiles bpp on bpp.id = b.id
where bm.is_active = true
  and b.status = 'active'::public.business_status
  and b.is_published = true
on conflict (id) do update
set
  business_id = excluded.business_id,
  display_name = excluded.display_name,
  job_title = excluded.job_title,
  counter_label = excluded.counter_label,
  is_accepting_queue = excluded.is_accepting_queue;

delete from public.business_public_staff bps
where not exists (
  select 1
  from public.business_members bm
  join public.businesses b on b.id = bm.business_id
  join public.business_public_profiles bpp on bpp.id = b.id
  where bm.id = bps.id
    and bm.is_active = true
    and b.status = 'active'::public.business_status
    and b.is_published = true
);

-- Repoint existing view while preserving exact column names, order, and types
create or replace view public.public_business_staff
with (security_invoker = true)
as
select
  id,
  business_id,
  display_name,
  job_title,
  counter_label,
  is_accepting_queue
from public.business_public_staff;

grant select on public.public_business_staff to anon, authenticated;

-- Repoint dependent public RLS policies from public.business_members
drop policy if exists staff_schedules_select_anon on public.staff_schedules;
create policy staff_schedules_select_anon
  on public.staff_schedules for select
  to anon
  using (
    exists (
      select 1
      from public.business_public_staff bps
      where bps.business_id = staff_schedules.business_id
        and bps.id = staff_schedules.staff_id
    )
  );

drop policy if exists staff_schedules_select_authenticated on public.staff_schedules;
create policy staff_schedules_select_authenticated
  on public.staff_schedules for select
  to authenticated
  using (
    exists (
      select 1
      from public.business_public_staff bps
      where bps.business_id = staff_schedules.business_id
        and bps.id = staff_schedules.staff_id
    )
    or (select private.is_business_member(staff_schedules.business_id))
    or (select private.is_platform_admin())
  );

drop policy if exists staff_services_select_anon on public.staff_services;
create policy staff_services_select_anon
  on public.staff_services for select
  to anon
  using (
    exists (
      select 1
      from public.business_public_staff bps
      join public.services s on s.id = staff_services.service_id and s.business_id = bps.business_id
      where bps.business_id = staff_services.business_id
        and bps.id = staff_services.staff_id
        and s.is_active = true
    )
  );

drop policy if exists staff_services_select_authenticated on public.staff_services;
create policy staff_services_select_authenticated
  on public.staff_services for select
  to authenticated
  using (
    exists (
      select 1
      from public.business_public_staff bps
      join public.services s on s.id = staff_services.service_id and s.business_id = bps.business_id
      where bps.business_id = staff_services.business_id
        and bps.id = staff_services.staff_id
        and s.is_active = true
    )
    or (select private.is_business_member(staff_services.business_id))
    or (select private.is_platform_admin())
  );

-- Lock down direct public.business_members reads from anon and unrelated customers
revoke all on table public.business_members from anon;
drop policy if exists business_members_select_anon_active on public.business_members;

drop policy if exists business_members_select_authenticated on public.business_members;
create policy business_members_select_authenticated
  on public.business_members for select
  to authenticated
  using (
    user_id = (select auth.uid())
    or (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );
