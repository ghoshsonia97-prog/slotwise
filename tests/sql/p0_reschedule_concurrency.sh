#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# Slotwise — Two-Session Local PostgreSQL Concurrency Test for Rescheduling
# Verifies concurrent public.reschedule_appointment() calls targeting the same
# slot serialize via pg_advisory_xact_lock and prevent double-booking.
#
# USAGE (isolated local PostgreSQL ONLY):
#   LOCAL_TEST_DB_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
#   ALLOW_DISPOSABLE_LOCAL_TEST_DB=YES \
#   bash tests/sql/p0_reschedule_concurrency.sh
# ============================================================================

if [[ "${ALLOW_DISPOSABLE_LOCAL_TEST_DB:-}" != "YES" ]]; then
  echo "ABORT: Set ALLOW_DISPOSABLE_LOCAL_TEST_DB=YES against an isolated local DB only."
  exit 1
fi

if [[ -z "${LOCAL_TEST_DB_URL:-}" ]]; then
  echo "ABORT: LOCAL_TEST_DB_URL is required."
  exit 1
fi

if [[ ! "${LOCAL_TEST_DB_URL}" =~ ^postgres(ql)?://[^/?#@[:space:]]+@(127\.0\.0\.1|localhost):[0-9]+/postgres(\?[^[:space:]]*)?$ ]]; then
  echo "ABORT: Refusing non-localhost database URL."
  exit 1
fi

TMPDIR="$(mktemp -d)"
cleanup() { rm -rf "${TMPDIR}"; }
trap cleanup EXIT

IDS="$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX <<'SQL'
do $$
declare
  v_cat uuid;
  v_u1 uuid := gen_random_uuid();
  v_biz uuid;
  v_svc uuid;
  v_mem uuid;
  v_day date := (now() at time zone 'UTC')::date + 2;
  v_s1 timestamptz := ((v_day::text || ' 09:00:00')::timestamp at time zone 'UTC');
  v_s2 timestamptz := ((v_day::text || ' 10:00:00')::timestamp at time zone 'UTC');
  v_target timestamptz := ((v_day::text || ' 12:00:00')::timestamp at time zone 'UTC');
  v_a1 uuid;
  v_a2 uuid;
begin
  select id into v_cat from public.categories where is_active = true limit 1;
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, confirmation_token, recovery_token, email_change_token_new, email_change, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, is_sso_user, is_anonymous)
  values ('00000000-0000-0000-0000-000000000000', v_u1, 'authenticated', 'authenticated', 'conc-resched-' || extract(epoch from now())::bigint || '@test.invalid', '', now(), '', '', '', '', '{"platform_role":"user"}'::jsonb, '{"full_name":"Conc Owner"}'::jsonb, now(), now(), false, false);

  insert into public.businesses (owner_id, category_id, name, slug, timezone, status, is_published, auto_confirm_bookings, approved_at, approved_by)
  values (v_u1, v_cat, 'Conc Resched Clinic', 'conc-resched-' || substr(md5(random()::text), 1, 8), 'UTC', 'active', true, true, now(), v_u1)
  returning id into v_biz;

  insert into public.business_hours (business_id, day_of_week, is_closed, open_time, close_time)
  select v_biz, d, false, '08:00'::time, '18:00'::time from generate_series(0, 6) d;

  insert into public.services (business_id, name, duration_minutes, price, currency, mode, is_active)
  values (v_biz, 'Conc Service', 30, 0, 'INR', 'both', true)
  returning id into v_svc;

  select id into v_mem from public.business_members where business_id = v_biz limit 1;

  select id into v_a1 from public.book_appointment(v_biz, v_svc, v_mem, null, 'A1', 'a1@test.invalid', null, v_s1, null);
  select id into v_a2 from public.book_appointment(v_biz, v_svc, v_mem, null, 'A2', 'a2@test.invalid', null, v_s2, null);

  create temp table if not exists _conc_out(line text);
  delete from _conc_out;
  insert into _conc_out values (v_a1 || '|' || v_a2 || '|' || v_mem || '|' || to_char(v_day, 'YYYY-MM-DD') || '|' || v_target::text);
end $$;
select line from pg_temp._conc_out;
SQL
)"

IFS='|' read -r APT1 APT2 STAFF_ID LOCAL_DATE TARGET_SLOT <<< "${IDS}"

(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX <<SQL >"${TMPDIR}/s1.out" 2>&1 || true
begin;
select public.reschedule_appointment('${APT1}'::uuid, '${TARGET_SLOT}'::timestamptz, '${STAFF_ID}'::uuid);
select pg_sleep(0.5);
commit;
SQL
) &
PID1=$!

sleep 0.1
(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX <<SQL >"${TMPDIR}/s2.out" 2>&1 || true
begin;
select public.reschedule_appointment('${APT2}'::uuid, '${TARGET_SLOT}'::timestamptz, '${STAFF_ID}'::uuid);
commit;
SQL
) &
PID2=$!

wait "${PID1}" "${PID2}"

COUNT_AT_TARGET=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select count(*) from public.appointments where id in ('${APT1}','${APT2}') and start_at = '${TARGET_SLOT}'::timestamptz;")
if [[ "${COUNT_AT_TARGET}" != "1" ]]; then
  echo "FAIL: Expected exactly 1 appointment at target slot, found ${COUNT_AT_TARGET}"
  cat "${TMPDIR}/s1.out" "${TMPDIR}/s2.out"
  exit 1
fi

echo "PASS: Concurrent reschedules serialized safely via pg_advisory_xact_lock (count=${COUNT_AT_TARGET})."
