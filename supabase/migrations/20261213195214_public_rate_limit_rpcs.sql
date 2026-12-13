-- ============================================================================
-- Migration 13: Restricted Service-Role Rate-Limit & Cleanup RPC Wrappers
-- Phase 1B-1 (SEC-H2 / MEDIUM-1):
--   - Adds expiration index on private.rate_limit_buckets.
--   - Exposes existing private.check_rate_limit() and race-safe expired bucket
--     cleanup via public wrappers executable exclusively by service_role.
-- ============================================================================

create index if not exists rate_limit_buckets_window_reset_idx
  on private.rate_limit_buckets (window_reset_at);

create or replace function public.check_rate_limit(
  p_bucket_key text,
  p_max_hits integer,
  p_window_seconds integer
)
returns table (
  allowed boolean,
  remaining integer,
  retry_after_seconds integer,
  reset_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_clean_key text := nullif(trim(coalesce(p_bucket_key, '')), '');
  v_allowed boolean;
  v_hits integer;
  v_reset_at timestamptz;
begin
  if v_clean_key is null or char_length(v_clean_key) > 256 then
    raise exception 'INVALID_INPUT: Bucket key must be between 1 and 256 characters'
      using errcode = '22023';
  end if;

  if p_max_hits is null or p_max_hits <= 0 then
    raise exception 'INVALID_INPUT: max_hits must be a positive integer'
      using errcode = '22023';
  end if;

  if p_window_seconds is null or p_window_seconds <= 0 then
    raise exception 'INVALID_INPUT: window_seconds must be a positive integer'
      using errcode = '22023';
  end if;

  v_allowed := private.check_rate_limit(v_clean_key, p_max_hits, p_window_seconds);

  select r.hit_count, r.window_reset_at
  into v_hits, v_reset_at
  from private.rate_limit_buckets r
  where r.bucket_key = v_clean_key;

  v_reset_at := coalesce(v_reset_at, now() + make_interval(secs => p_window_seconds));

  return query
  select
    v_allowed,
    greatest(0, p_max_hits - coalesce(v_hits, 0)),
    case
      when v_allowed then 0
      else greatest(1, ceil(extract(epoch from (v_reset_at - now())))::integer)
    end,
    v_reset_at;
end;
$$;

revoke all on function public.check_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.check_rate_limit(text, integer, integer) to service_role;

create or replace function public.cleanup_expired_rate_limits(
  p_limit integer default 5000
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 5000), 50000));
  v_deleted integer := 0;
begin
  -- Lock only expired rows without blocking active increments and re-verify
  -- window_reset_at <= now() on delete so refreshed buckets are never purged.
  with doomed as (
    select r.bucket_key
    from private.rate_limit_buckets r
    where r.window_reset_at <= now()
    order by r.window_reset_at asc
    limit v_limit
    for update skip locked
  )
  delete from private.rate_limit_buckets target
  using doomed
  where target.bucket_key = doomed.bucket_key
    and target.window_reset_at <= now();

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.cleanup_expired_rate_limits(integer) from public, anon, authenticated;
grant execute on function public.cleanup_expired_rate_limits(integer) to service_role;
