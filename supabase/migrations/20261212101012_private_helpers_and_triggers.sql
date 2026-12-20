-- Migration 03: Private RLS helper functions, audit/security guard triggers, and rate limiter

grant usage on schema private to authenticated;

-- 1. Timestamp maintenance helper
create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function private.set_updated_at();

create trigger businesses_set_updated_at
  before update on public.businesses
  for each row execute function private.set_updated_at();

create trigger business_members_set_updated_at
  before update on public.business_members
  for each row execute function private.set_updated_at();

create trigger services_set_updated_at
  before update on public.services
  for each row execute function private.set_updated_at();

create trigger appointments_set_updated_at
  before update on public.appointments
  for each row execute function private.set_updated_at();

-- 2. Private RLS authorization helpers (never exposed on PostgREST)
create or replace function private.is_platform_admin()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    ((select auth.jwt()) -> 'app_metadata' ->> 'platform_role') = 'admin',
    false
  );
$$;

create or replace function private.is_business_member(p_business_id uuid)
returns boolean
language sql
security definer
set search_path = ''
stable
as $$
  select exists (
    select 1
    from public.business_members bm
    where bm.business_id = p_business_id
      and bm.user_id = (select auth.uid())
      and bm.is_active = true
  );
$$;

create or replace function private.is_business_owner(p_business_id uuid)
returns boolean
language sql
security definer
set search_path = ''
stable
as $$
  select exists (
    select 1
    from public.business_members bm
    where bm.business_id = p_business_id
      and bm.user_id = (select auth.uid())
      and bm.role = 'owner'
      and bm.is_active = true
  );
$$;

create or replace function private.is_self_staff(p_staff_id uuid)
returns boolean
language sql
security definer
set search_path = ''
stable
as $$
  select exists (
    select 1
    from public.business_members bm
    where bm.id = p_staff_id
      and bm.user_id = (select auth.uid())
      and bm.is_active = true
  );
$$;

revoke all on function private.is_platform_admin() from public, anon;
revoke all on function private.is_business_member(uuid) from public, anon;
revoke all on function private.is_business_owner(uuid) from public, anon;
revoke all on function private.is_self_staff(uuid) from public, anon;
grant execute on function private.is_platform_admin() to authenticated;
grant execute on function private.is_business_member(uuid) to authenticated;
grant execute on function private.is_business_owner(uuid) to authenticated;
grant execute on function private.is_self_staff(uuid) to authenticated;

-- 3. Auth user provisioning trigger (creates profile row on signup)
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', '')
  )
  on conflict (id) do update
    set email = excluded.email;
  return new;
end;
$$;

do $$
begin
  if not exists (
    select 1
    from pg_trigger
    where tgname = 'on_auth_user_created'
      and tgrelid = 'auth.users'::regclass
      and not tgisinternal
  ) then
    create trigger on_auth_user_created
      after insert on auth.users
      for each row execute function private.handle_new_user();
  end if;
end $$;

-- 4. Guard trigger: prevent Business Owners from self-approving or mutating admin fields
-- Uses SECURITY INVOKER so current_user reflects the calling role ('authenticated' vs 'service_role').
create or replace function private.protect_business_admin_fields()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin')
     and not private.is_platform_admin() then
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

create trigger businesses_protect_admin_fields
  before update on public.businesses
  for each row execute function private.protect_business_admin_fields();

-- 5. Provisioning trigger: atomically create owner membership and secret record
create or replace function private.on_business_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.business_members (business_id, user_id, role, display_name)
  select new.id, new.owner_id, 'owner', coalesce(nullif(p.full_name, ''), p.email, 'Owner')
  from public.profiles p
  where p.id = new.owner_id
  on conflict (business_id, user_id) do nothing;

  insert into public.business_secrets (business_id)
  values (new.id)
  on conflict (business_id) do nothing;

  return new;
end;
$$;

create trigger businesses_after_insert
  after insert on public.businesses
  for each row execute function private.on_business_created();

-- 6. Guard trigger: prevent removing, deactivating, or demoting the sole active owner
create or replace function private.prevent_sole_owner_removal()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_other_owners integer;
begin
  if old.role = 'owner' and old.is_active = true then
    if tg_op = 'DELETE'
       or new.role <> 'owner'
       or new.is_active = false then
      -- Allow cascade cleanup if the parent business is already being deleted
      if exists (select 1 from public.businesses b where b.id = old.business_id) then
        select count(*) into v_other_owners
        from public.business_members bm
        where bm.business_id = old.business_id
          and bm.id <> old.id
          and bm.role = 'owner'
          and bm.is_active = true;

        if v_other_owners = 0 then
          raise exception 'Business must retain at least one active owner'
            using errcode = '23514';
        end if;
      end if;
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger business_members_prevent_sole_owner_removal
  before update or delete on public.business_members
  for each row execute function private.prevent_sole_owner_removal();

-- 7. Sliding-window rate limiter helper (server-only)
create or replace function private.check_rate_limit(
  p_bucket_key text,
  p_max_hits integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_hits integer;
begin
  insert into private.rate_limit_buckets (bucket_key, hit_count, window_reset_at)
  values (p_bucket_key, 1, v_now + make_interval(secs => p_window_seconds))
  on conflict (bucket_key) do update
    set
      hit_count = case
        when private.rate_limit_buckets.window_reset_at <= v_now then 1
        else private.rate_limit_buckets.hit_count + 1
      end,
      window_reset_at = case
        when private.rate_limit_buckets.window_reset_at <= v_now then v_now + make_interval(secs => p_window_seconds)
        else private.rate_limit_buckets.window_reset_at
      end
  returning hit_count into v_hits;

  return v_hits <= p_max_hits;
end;
$$;

revoke all on function private.check_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function private.check_rate_limit(text, integer, integer) to service_role;
