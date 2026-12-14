#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# Phase 1B-2 Two-Session Concurrency Test Runner (Disposable Local DB Only)
#
# Tests true multi-session advisory-lock and FK race conditions:
#   - CT-1: Two concurrent INSERTs at 2 pending businesses
#   - CT-2: Two concurrent admin ownership transfers at cap
#   - CT-5: Concurrent business unpublish vs staff activation (0 FK 23503 errors)
#   - CT-6: Concurrent business publish vs staff deletion (0 FK 23503 errors)
#   - CT-7: Concurrent business DELETE vs member UPDATE (0 deadlock)
#   - CT-8: Concurrent advance_queue_ticket() SKIP LOCKED
#   - CT-9: Concurrent queue session close vs issue_queue_ticket()
#   - CT-10: Maintenance GUC rejection on authenticated & service_role (open & closed)
#
# USAGE:
#   LOCAL_TEST_DB_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
#     bash tests/sql/phase_1b2_two_session_concurrency.sh
# ============================================================================

if [[ -z "${LOCAL_TEST_DB_URL:-}" ]]; then
  echo "ERROR: LOCAL_TEST_DB_URL is not set. Point ONLY to a disposable local Postgres instance." >&2
  exit 1
fi

if [[ "${LOCAL_TEST_DB_URL}" == *"ebxsmlcukmywxjsvjuzi"* ]]; then
  echo "ERROR: Refusing to run concurrency mutations against production project ebxsmlcukmywxjsvjuzi." >&2
  exit 1
fi

if ! command -v psql >/dev/null 2>&1; then
  echo "ERROR: psql is required to run two-session PostgreSQL concurrency tests." >&2
  exit 1
fi

TMPDIR=$(mktemp -d)
trap 'rm -rf "${TMPDIR}"' EXIT

OWNER_ID="11111111-1111-4111-8111-111111111111"
OWNER2_ID="22222222-2222-4222-8222-222222222222"
STAFF_USER_ID="33333333-3333-4333-8333-333333333333"
ADMIN_ID="55555555-5555-4555-8555-555555555555"
CAT_ID="66666666-6666-4666-8666-666666666666"
BIZ_PUB_ID="77777777-7777-4777-8777-777777777771"
BIZ_DEL_ID="77777777-7777-4777-8777-777777777772"
STAFF_MEM_ID="88888888-8888-4888-8888-888888888881"
STAFF_DEL_ID="88888888-8888-4888-8888-888888888882"
SVC_ID="99999999-9999-4999-8999-999999999991"

fail_if_deadlock() {
  for f in "$@"; do
    if grep -qiE "40P01|deadlock detected" "${f}"; then
      echo "DEADLOCK DETECTED in ${f}:" >&2
      cat "${f}" >&2
      exit 1
    fi
  done
}

echo "[1/7] Seeding isolated disposable fixtures..."
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 <<SQL
insert into public.categories (id, slug, name, sort_order)
values ('${CAT_ID}', 'conc-test-cat', 'Concurrency Cat', 999)
on conflict (id) do nothing;

insert into auth.users (id, email) values
  ('${OWNER_ID}', 'conc-owner1@test.local'),
  ('${OWNER2_ID}', 'conc-owner2@test.local'),
  ('${STAFF_USER_ID}', 'conc-staff@test.local'),
  ('${ADMIN_ID}', 'conc-admin@test.local')
on conflict (id) do nothing;

insert into public.profiles (id, email, full_name) values
  ('${OWNER_ID}', 'conc-owner1@test.local', 'Conc Owner 1'),
  ('${OWNER2_ID}', 'conc-owner2@test.local', 'Conc Owner 2'),
  ('${STAFF_USER_ID}', 'conc-staff@test.local', 'Conc Staff'),
  ('${ADMIN_ID}', 'conc-admin@test.local', 'Conc Admin')
on conflict (id) do nothing;

delete from public.businesses where id in ('${BIZ_PUB_ID}', '${BIZ_DEL_ID}') or slug like 'ct-%';

insert into public.businesses (id, owner_id, category_id, name, slug, timezone, status, is_published) values
  ('${BIZ_PUB_ID}', '${OWNER_ID}', '${CAT_ID}', 'Pub Race Biz', 'ct-pub-race', 'UTC', 'active', true),
  ('${BIZ_DEL_ID}', '${OWNER2_ID}', '${CAT_ID}', 'Del Race Biz', 'ct-del-race', 'UTC', 'active', true);

insert into public.business_members (id, business_id, user_id, role, display_name, is_active) values
  ('${STAFF_MEM_ID}', '${BIZ_PUB_ID}', '${STAFF_USER_ID}', 'staff', 'Race Staff', false),
  ('${STAFF_DEL_ID}', '${BIZ_DEL_ID}', '${STAFF_USER_ID}', 'staff', 'Del Staff', true)
on conflict do nothing;

insert into public.services (id, business_id, name, duration_minutes, mode, queue_prefix, is_active) values
  ('${SVC_ID}', '${BIZ_PUB_ID}', 'Race Queue Service', 10, 'both', 'R', true)
on conflict (id) do nothing;
SQL

echo "[2/7] CT-1: Concurrent pending business inserts at count 2..."
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 <<SQL
insert into public.businesses (owner_id, category_id, name, slug, timezone, status) values
  ('${OWNER_ID}', '${CAT_ID}', 'CT Pending 1', 'ct-pending-1', 'UTC', 'pending_verification'),
  ('${OWNER_ID}', '${CAT_ID}', 'CT Pending 2', 'ct-pending-2', 'UTC', 'pending_verification');
SQL

(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct1_a.out" 2>&1 || echo "EXIT_FAIL" >>"${TMPDIR}/ct1_a.out"
begin;
select set_config('request.jwt.claims', '{"sub":"${OWNER_ID}","role":"authenticated"}', true);
set local role authenticated;
insert into public.businesses (owner_id, category_id, name, slug, timezone)
values ('${OWNER_ID}', '${CAT_ID}', 'CT Race A', 'ct-race-a', 'UTC');
commit;
SQL
) &
PID_A=$!

(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct1_b.out" 2>&1 || echo "EXIT_FAIL" >>"${TMPDIR}/ct1_b.out"
begin;
select set_config('request.jwt.claims', '{"sub":"${OWNER_ID}","role":"authenticated"}', true);
set local role authenticated;
insert into public.businesses (owner_id, category_id, name, slug, timezone)
values ('${OWNER_ID}', '${CAT_ID}', 'CT Race B', 'ct-race-b', 'UTC');
commit;
SQL
) &
PID_B=$!
wait "${PID_A}" "${PID_B}"

fail_if_deadlock "${TMPDIR}/ct1_a.out" "${TMPDIR}/ct1_b.out"
CT1_COMMITS=$(grep -l "^COMMIT$" "${TMPDIR}/ct1_a.out" "${TMPDIR}/ct1_b.out" | wc -l | tr -d ' ')
CT1_P0001=$(grep -lE "P0001|PENDING_BUSINESS_LIMIT" "${TMPDIR}/ct1_a.out" "${TMPDIR}/ct1_b.out" | wc -l | tr -d ' ')
CT1_COUNT=$(psql "${LOCAL_TEST_DB_URL}" -tAc "select count(*) from public.businesses where owner_id='${OWNER_ID}' and status='pending_verification';")
if [[ "${CT1_COMMITS}" != "1" || "${CT1_P0001}" != "1" || "${CT1_COUNT}" != "3" ]]; then
  echo "CT-1 FAILED (commits=${CT1_COMMITS}, p0001=${CT1_P0001}, count=${CT1_COUNT})" >&2
  cat "${TMPDIR}/ct1_a.out" "${TMPDIR}/ct1_b.out" >&2
  exit 1
fi
echo "CT-1 PASSED (1 COMMIT, 1 P0001, pending count = 3)."

echo "[3/7] CT-5: Concurrent business unpublish vs staff activation..."
(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct5_unpub.out" 2>&1
begin;
update public.businesses set is_published = false where id = '${BIZ_PUB_ID}';
select pg_sleep(0.5);
commit;
SQL
) &
PID_UNPUB=$!

sleep 0.1
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct5_act.out" 2>&1
update public.business_members set is_active = true where id = '${STAFF_MEM_ID}';
SQL
wait "${PID_UNPUB}"
fail_if_deadlock "${TMPDIR}/ct5_unpub.out" "${TMPDIR}/ct5_act.out"

CT5_STALE=$(psql "${LOCAL_TEST_DB_URL}" -tAc "select count(*) from public.business_public_staff where business_id='${BIZ_PUB_ID}';")
if [[ "${CT5_STALE}" != "0" ]]; then
  echo "CT-5 FAILED: stale projection rows remained (${CT5_STALE})" >&2
  exit 1
fi
echo "CT-5 PASSED (0 FK errors, 0 stale rows)."

echo "[4/7] CT-6: Concurrent business publish vs staff deletion..."
(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct6_del.out" 2>&1
begin;
delete from public.business_members where id = '${STAFF_MEM_ID}';
select pg_sleep(0.5);
commit;
SQL
) &
PID_DEL=$!
sleep 0.1
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct6_pub.out" 2>&1
update public.businesses set is_published = true where id = '${BIZ_PUB_ID}';
SQL
wait "${PID_DEL}"
fail_if_deadlock "${TMPDIR}/ct6_del.out" "${TMPDIR}/ct6_pub.out"

CT6_COUNT=$(psql "${LOCAL_TEST_DB_URL}" -tAc "select count(*) from public.business_public_staff where business_id='${BIZ_PUB_ID}';")
CT6_HAS_DELETED=$(psql "${LOCAL_TEST_DB_URL}" -tAc "select count(*) from public.business_public_staff where id='${STAFF_MEM_ID}';")
if [[ "${CT6_COUNT}" != "1" || "${CT6_HAS_DELETED}" != "0" ]]; then
  echo "CT-6 FAILED: expected 1 owner row and 0 deleted staff rows, got count=${CT6_COUNT}, deleted_present=${CT6_HAS_DELETED}" >&2
  exit 1
fi
echo "CT-6 PASSED (0 FK 23503 errors, 1 owner row present, deleted staff absent)."

echo "[5/7] CT-7: Concurrent business DELETE vs member UPDATE (deadlock check)..."
(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct7_delbiz.out" 2>&1
begin;
delete from public.businesses where id = '${BIZ_DEL_ID}';
select pg_sleep(0.3);
commit;
SQL
) &
PID_DELBIZ=$!
set +e
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct7_updmem.out" 2>&1
update public.business_members set display_name = 'Updated During Delete' where id = '${STAFF_DEL_ID}';
SQL
CT7_UPD_STATUS=$?
set -e
wait "${PID_DELBIZ}"
fail_if_deadlock "${TMPDIR}/ct7_delbiz.out" "${TMPDIR}/ct7_updmem.out"
if [[ "${CT7_UPD_STATUS}" != "0" ]]; then
  echo "CT-7 FAILED with unexpected error on member update:" >&2
  cat "${TMPDIR}/ct7_updmem.out" >&2
  exit 1
fi
CT7_REM=$(psql "${LOCAL_TEST_DB_URL}" -tAc "select count(*) from public.business_public_staff where business_id='${BIZ_DEL_ID}';")
if [[ "${CT7_REM}" != "0" ]]; then
  echo "CT-7 FAILED: orphaned public staff rows after business deletion (${CT7_REM})" >&2
  exit 1
fi
echo "CT-7 PASSED (0 deadlock, 0 orphan projection rows)."

echo "[6/7] CT-2: Two concurrent admin ownership transfers targeting owner at 2 pending..."
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 <<SQL
insert into public.businesses (owner_id, category_id, name, slug, timezone, status) values
  ('${OWNER2_ID}', '${CAT_ID}', 'CT Transfer A', 'ct-transfer-a', 'UTC', 'pending_verification'),
  ('${OWNER2_ID}', '${CAT_ID}', 'CT Transfer B', 'ct-transfer-b', 'UTC', 'pending_verification');
delete from public.businesses where id in (
  select id from public.businesses
  where owner_id = '${OWNER_ID}' and status = 'pending_verification'
  order by created_at desc
  limit 1
);
SQL

CT2_BEFORE=$(psql "${LOCAL_TEST_DB_URL}" -tAc "select count(*) from public.businesses where owner_id='${OWNER_ID}' and status='pending_verification';")
if [[ "${CT2_BEFORE}" != "2" ]]; then
  echo "CT-2 SETUP FAILED: expected 2 pending before transfer, got ${CT2_BEFORE}" >&2
  exit 1
fi

(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct2_a.out" 2>&1 || echo "EXIT_FAIL" >>"${TMPDIR}/ct2_a.out"
begin;
select set_config('request.jwt.claims', '{"sub":"${ADMIN_ID}","role":"authenticated","app_metadata":{"platform_role":"admin"}}', true);
set local role authenticated;
update public.businesses set owner_id = '${OWNER_ID}' where slug = 'ct-transfer-a';
commit;
SQL
) &
PID_TR_A=$!
(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct2_b.out" 2>&1 || echo "EXIT_FAIL" >>"${TMPDIR}/ct2_b.out"
begin;
select set_config('request.jwt.claims', '{"sub":"${ADMIN_ID}","role":"authenticated","app_metadata":{"platform_role":"admin"}}', true);
set local role authenticated;
update public.businesses set owner_id = '${OWNER_ID}' where slug = 'ct-transfer-b';
commit;
SQL
) &
PID_TR_B=$!
wait "${PID_TR_A}" "${PID_TR_B}"

fail_if_deadlock "${TMPDIR}/ct2_a.out" "${TMPDIR}/ct2_b.out"
CT2_COMMITS=$(grep -l "^COMMIT$" "${TMPDIR}/ct2_a.out" "${TMPDIR}/ct2_b.out" | wc -l | tr -d ' ')
CT2_P0001=$(grep -lE "P0001|PENDING_BUSINESS_LIMIT" "${TMPDIR}/ct2_a.out" "${TMPDIR}/ct2_b.out" | wc -l | tr -d ' ')
CT2_COUNT=$(psql "${LOCAL_TEST_DB_URL}" -tAc "select count(*) from public.businesses where owner_id='${OWNER_ID}' and status='pending_verification';")
if [[ "${CT2_COMMITS}" != "1" || "${CT2_P0001}" != "1" || "${CT2_COUNT}" != "3" ]]; then
  echo "CT-2 FAILED (commits=${CT2_COMMITS}, p0001=${CT2_P0001}, count=${CT2_COUNT})" >&2
  cat "${TMPDIR}/ct2_a.out" "${TMPDIR}/ct2_b.out" >&2
  exit 1
fi
echo "CT-2 PASSED (1 COMMIT, 1 P0001, pending count = 3)."

echo "[7/7] CT-8, CT-9 & CT-10: Queue SKIP LOCKED, close vs issue, and GUC/open/closed boundaries..."
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 <<SQL
insert into public.business_members (id, business_id, user_id, role, display_name, is_active)
values ('${STAFF_MEM_ID}', '${BIZ_PUB_ID}', '${STAFF_USER_ID}', 'staff', 'Race Staff', true)
on conflict (business_id, user_id) do update set is_active = true;
SQL
TICKET_ID=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX <<SQL
begin;
set local role service_role;
select (public.issue_queue_ticket('${BIZ_PUB_ID}', '${SVC_ID}', null, 'Conc Walkin', null, null, 'walk_in_desk', null, null)).id;
commit;
SQL
)
OWNER_MEM_ID=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select id from public.business_members where business_id='${BIZ_PUB_ID}' and user_id='${OWNER_ID}';")
SESSION_ID=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select session_id from public.queue_tickets where id='${TICKET_ID}';")

# CT-10 Part 1 & 2 on OPEN session BEFORE closing
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct10_open.out" 2>&1
do \$\$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', '${OWNER_ID}', 'role', 'authenticated')::text, true);
  perform set_config('app.allow_queue_seq_maintenance', 'on', true);
  set local role authenticated;
  begin
    update public.queue_sessions set last_ticket_seq = 99 where id = '${SESSION_ID}';
    raise exception 'CT-10a FAILED: authenticated used maintenance GUC on open session';
  exception when sqlstate '42501' then
    null;
  end;

  reset role;
  perform set_config('app.allow_queue_seq_maintenance', 'on', true);
  set local role service_role;
  begin
    update public.queue_sessions set last_ticket_seq = last_ticket_seq + 2 where id = '${SESSION_ID}';
    raise exception 'CT-10b FAILED: service_role incremented sequence by +2 on open session';
  exception when sqlstate '22023' then
    null;
  end;
end \$\$;
SQL

# CT-8: Concurrent advance_queue_ticket() SKIP LOCKED
(
  psql "${LOCAL_TEST_DB_URL}" -v VERBOSITY=verbose -qtAX <<SQL >"${TMPDIR}/ct8_a.out" 2>&1
begin;
set local role service_role;
select coalesce((public.advance_queue_ticket('${BIZ_PUB_ID}', '${OWNER_MEM_ID}', '${SVC_ID}')).id::text, 'NONE');
commit;
SQL
) &
PID_ADV1=$!
(
  psql "${LOCAL_TEST_DB_URL}" -v VERBOSITY=verbose -qtAX <<SQL >"${TMPDIR}/ct8_b.out" 2>&1
begin;
set local role service_role;
select coalesce((public.advance_queue_ticket('${BIZ_PUB_ID}', '${OWNER_MEM_ID}', '${SVC_ID}')).id::text, 'NONE');
commit;
SQL
) &
PID_ADV2=$!
wait "${PID_ADV1}" "${PID_ADV2}"
fail_if_deadlock "${TMPDIR}/ct8_a.out" "${TMPDIR}/ct8_b.out"

WINNERS=$(cat "${TMPDIR}/ct8_a.out" "${TMPDIR}/ct8_b.out" | grep -cx "${TICKET_ID}" || true)
NONE_COUNT=$(cat "${TMPDIR}/ct8_a.out" "${TMPDIR}/ct8_b.out" | grep -cx "NONE" || true)
CT8_STATUS=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select status::text from public.queue_tickets where id='${TICKET_ID}';")
if [[ "${WINNERS}" != "1" || "${NONE_COUNT}" != "1" || "${CT8_STATUS}" != "called" ]]; then
  echo "CT-8 FAILED: winners=${WINNERS}, none=${NONE_COUNT}, status=${CT8_STATUS}" >&2
  cat "${TMPDIR}/ct8_a.out" "${TMPDIR}/ct8_b.out" >&2
  exit 1
fi

# CT-9: Concurrent close vs issue_queue_ticket()
(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct9_close.out" 2>&1
begin;
update public.queue_sessions set status = 'closed', closed_at = now() + interval '1 minute' where id = '${SESSION_ID}';
select pg_sleep(0.3);
commit;
SQL
) &
PID_CLOSE=$!
sleep 0.1
set +e
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -qtAX <<SQL >"${TMPDIR}/ct9_issue.out" 2>&1
begin;
set local role service_role;
select (public.issue_queue_ticket('${BIZ_PUB_ID}', '${SVC_ID}', null, 'Late Walkin', null, null, 'walk_in_desk', null, null)).id;
commit;
SQL
CT9_ISSUE_STATUS=$?
set -e
wait "${PID_CLOSE}"
fail_if_deadlock "${TMPDIR}/ct9_close.out" "${TMPDIR}/ct9_issue.out"

CT9_SEQ=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select last_ticket_seq from public.queue_sessions where id='${SESSION_ID}';")
CT9_TICKETS=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select count(*) from public.queue_tickets where session_id='${SESSION_ID}';")
if [[ "${CT9_ISSUE_STATUS}" == "0" ]] || [[ "${CT9_SEQ}" != "1" ]] || [[ "${CT9_TICKETS}" != "1" ]] || ! grep -qE "^ERROR:[[:space:]]+22023:" "${TMPDIR}/ct9_issue.out" || ! grep -qi "Queue session is currently closed" "${TMPDIR}/ct9_issue.out"; then
  echo "CT-9 FAILED (issue_rc=${CT9_ISSUE_STATUS}, seq=${CT9_SEQ}, tickets=${CT9_TICKETS})" >&2
  cat "${TMPDIR}/ct9_close.out" "${TMPDIR}/ct9_issue.out" >&2
  exit 1
fi

# CT-10 Part 3: Closed-session protection & postgres-only maintenance boundary
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct10_closed.out" 2>&1
do \$\$
begin
  perform set_config('app.allow_queue_seq_maintenance', 'on', true);
  set local role service_role;
  begin
    update public.queue_sessions set last_ticket_seq = 999 where id = '${SESSION_ID}';
    raise exception 'CT-10c FAILED: service_role modified closed session';
  exception when sqlstate '42501' then
    null;
  end;

  reset role;
  perform set_config('app.allow_queue_seq_maintenance', 'on', true);
  begin
    update public.queue_sessions set status = 'open', closed_at = null where id = '${SESSION_ID}';
    raise exception 'CT-10d FAILED: maintenance reopened closed session';
  exception when sqlstate '42501' then
    null;
  end;

  update public.queue_sessions set last_ticket_seq = 77 where id = '${SESSION_ID}';
end \$\$;
SQL

CT10_FINAL_SEQ=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select last_ticket_seq from public.queue_sessions where id='${SESSION_ID}';")
if [[ "${CT10_FINAL_SEQ}" != "77" ]]; then
  echo "CT-10 FAILED: expected maintenance last_ticket_seq = 77, got ${CT10_FINAL_SEQ}" >&2
  exit 1
fi
echo "CT-8, CT-9 & CT-10 PASSED."

echo "ALL TWO-SESSION CONCURRENCY CHECKS PASSED."
