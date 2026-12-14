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
#   - CT-8: Concurrent advance_queue_ticket() overlapping row locks & SKIP LOCKED
#   - CT-9: Concurrent queue session close vs issue_queue_ticket() (SQLSTATE 22023)
#   - CT-10: Maintenance GUC rejection on authenticated & service_role (open & closed)
#
# USAGE:
#   LOCAL_TEST_DB_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
#     bash tests/sql/phase_1b2_two_session_concurrency.sh
# ============================================================================

EXPECTED_LOCAL_PG_PORT="54322"
EXPECTED_LOCAL_PG_DB="postgres"
LOCK_NAMESPACE="919191"
SETUP_MUTATED="0"

is_safe_local_db_url() {
  local url="${1:-}"
  if [[ -z "${url}" ]]; then
    return 1
  fi
  if [[ "${url}" == *"ebxsmlcukmywxjsvjuzi"* ]] \
     || [[ "${url}" == *".supabase.co"* ]] \
     || [[ "${url}" == *".pooler.supabase.com"* ]] \
     || [[ "${url}" == *"supabase.com"* ]]; then
    return 1
  fi
  if [[ "${url}" =~ ^postgres(ql)?://[^/?#@[:space:]]+@(127\.0\.0\.1|localhost):${EXPECTED_LOCAL_PG_PORT}/${EXPECTED_LOCAL_PG_DB}(\?[^[:space:]]*)?$ ]]; then
    VALIDATED_HOST="${BASH_REMATCH[2]}"
    return 0
  fi
  return 1
}

VALIDATED_HOST=""

if [[ -z "${LOCAL_TEST_DB_URL:-}" ]]; then
  echo "ERROR: LOCAL_TEST_DB_URL is not set. Point ONLY to a disposable local Postgres instance on 127.0.0.1:${EXPECTED_LOCAL_PG_PORT}/${EXPECTED_LOCAL_PG_DB}." >&2
  exit 1
fi

if ! is_safe_local_db_url "${LOCAL_TEST_DB_URL}"; then
  echo "ERROR: Refusing LOCAL_TEST_DB_URL. Only loopback URLs targeting (127.0.0.1|localhost):${EXPECTED_LOCAL_PG_PORT}/${EXPECTED_LOCAL_PG_DB} without hosted Supabase domains are allowed." >&2
  exit 1
fi

if ! command -v psql >/dev/null 2>&1; then
  echo "ERROR: psql is required to run two-session PostgreSQL concurrency tests." >&2
  exit 1
fi

DB_CHECK=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select current_database();")
if [[ "${DB_CHECK}" != "${EXPECTED_LOCAL_PG_DB}" ]]; then
  echo "ERROR: Connected database '${DB_CHECK}' does not match expected '${EXPECTED_LOCAL_PG_DB}'." >&2
  exit 1
fi
echo "Verified disposable local target: host=${VALIDATED_HOST}, port=${EXPECTED_LOCAL_PG_PORT}, db=${EXPECTED_LOCAL_PG_DB}."

TMPDIR=$(mktemp -d)
RUN_TAG="ct14b2-$(date +%s)-$$-${RANDOM}"

UUID_LIST=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select gen_random_uuid()::text from generate_series(1, 16);")
UUID_ARRAY=()
while IFS= read -r uid; do
  [[ -n "${uid}" ]] && UUID_ARRAY+=("${uid}")
done <<< "${UUID_LIST}"
if [[ "${#UUID_ARRAY[@]}" != "16" ]]; then
  echo "ERROR: Failed to generate 16 per-run fixture UUIDs." >&2
  exit 1
fi

OWNER_ID="${UUID_ARRAY[0]}"
OWNER2_ID="${UUID_ARRAY[1]}"
STAFF_USER_ID="${UUID_ARRAY[2]}"
ADMIN_ID="${UUID_ARRAY[3]}"
CAT_ID="${UUID_ARRAY[4]}"
BIZ_PUB_ID="${UUID_ARRAY[5]}"
BIZ_DEL_ID="${UUID_ARRAY[6]}"
BIZ_PEND1_ID="${UUID_ARRAY[7]}"
BIZ_PEND2_ID="${UUID_ARRAY[8]}"
BIZ_RACE_A_ID="${UUID_ARRAY[9]}"
BIZ_RACE_B_ID="${UUID_ARRAY[10]}"
BIZ_TR_A_ID="${UUID_ARRAY[11]}"
BIZ_TR_B_ID="${UUID_ARRAY[12]}"
STAFF_MEM_ID="${UUID_ARRAY[13]}"
STAFF_DEL_ID="${UUID_ARRAY[14]}"
SVC_ID="${UUID_ARRAY[15]}"

ALL_TEST_BIZ_IDS="'${BIZ_PUB_ID}', '${BIZ_DEL_ID}', '${BIZ_PEND1_ID}', '${BIZ_PEND2_ID}', '${BIZ_RACE_A_ID}', '${BIZ_RACE_B_ID}', '${BIZ_TR_A_ID}', '${BIZ_TR_B_ID}'"

delete_exact_fixtures() {
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 <<SQL
delete from public.queue_tickets where business_id in (${ALL_TEST_BIZ_IDS});
delete from public.queue_sessions where business_id in (${ALL_TEST_BIZ_IDS});
delete from public.services where id = '${SVC_ID}' or business_id in (${ALL_TEST_BIZ_IDS});
delete from public.businesses where id in (${ALL_TEST_BIZ_IDS});
delete from public.categories where id = '${CAT_ID}';
delete from auth.users where id in ('${OWNER_ID}', '${OWNER2_ID}', '${STAFF_USER_ID}', '${ADMIN_ID}');
SQL
}

cleanup() {
  local exit_code=$?
  if [[ "${SETUP_MUTATED}" == "1" ]] \
     && is_safe_local_db_url "${LOCAL_TEST_DB_URL:-}" \
     && command -v psql >/dev/null 2>&1; then
    delete_exact_fixtures >/dev/null 2>&1 || true
  fi
  if [[ -n "${TMPDIR:-}" ]]; then
    rm -rf "${TMPDIR}"
  fi
  exit "${exit_code}"
}
trap cleanup EXIT

fail_if_deadlock() {
  for f in "$@"; do
    if [[ -f "${f}" ]] && grep -qiE "40P01|deadlock detected" "${f}"; then
      echo "DEADLOCK DETECTED in ${f}:" >&2
      cat "${f}" >&2
      exit 1
    fi
  done
}

wait_pid_checked() {
  local pid="$1"
  local label="$2"
  shift 2
  local rc=0
  set +e
  wait "${pid}"
  rc=$?
  set -e
  fail_if_deadlock "$@"
  if [[ "${rc}" != "0" ]]; then
    echo "${label} FAILED: background psql exited with status ${rc}" >&2
    for f in "$@"; do
      if [[ -f "${f}" ]]; then
        echo "--- ${f} ---" >&2
        cat "${f}" >&2
      fi
    done
    exit 1
  fi
}

wait_for_advisory_barrier() {
  local pid="$1"
  local objid="$2"
  local label="$3"
  local logfile="$4"
  local tries=0
  local locked=""

  while [[ "${tries}" -lt 150 ]]; do
    locked=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX \
      -c "select 1 from pg_locks where locktype = 'advisory' and classid = ${LOCK_NAMESPACE} and objid = ${objid} and granted = true limit 1;")
    if [[ "${locked}" == "1" ]]; then
      return 0
    fi
    if ! kill -0 "${pid}" 2>/dev/null; then
      wait_pid_checked "${pid}" "${label}" "${logfile}"
      echo "${label} FAILED: background session exited before reaching advisory barrier ${objid}" >&2
      if [[ -f "${logfile}" ]]; then
        cat "${logfile}" >&2
      fi
      exit 1
    fi
    sleep 0.02
    tries=$((tries + 1))
  done

  echo "${label} FAILED: timed out waiting for advisory barrier ${objid}" >&2
  if [[ -f "${logfile}" ]]; then
    cat "${logfile}" >&2
  fi
  exit 1
}

echo "[1/7] Seeding isolated disposable fixtures..."
SETUP_MUTATED="1"
delete_exact_fixtures

psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 <<SQL
insert into public.categories (id, slug, name, sort_order)
values ('${CAT_ID}', '${RUN_TAG}-cat', 'Concurrency Cat', 999);

insert into auth.users (id, email) values
  ('${OWNER_ID}', '${RUN_TAG}-owner1@test.local'),
  ('${OWNER2_ID}', '${RUN_TAG}-owner2@test.local'),
  ('${STAFF_USER_ID}', '${RUN_TAG}-staff@test.local'),
  ('${ADMIN_ID}', '${RUN_TAG}-admin@test.local');

insert into public.profiles (id, email, full_name) values
  ('${OWNER_ID}', '${RUN_TAG}-owner1@test.local', 'Conc Owner 1'),
  ('${OWNER2_ID}', '${RUN_TAG}-owner2@test.local', 'Conc Owner 2'),
  ('${STAFF_USER_ID}', '${RUN_TAG}-staff@test.local', 'Conc Staff'),
  ('${ADMIN_ID}', '${RUN_TAG}-admin@test.local', 'Conc Admin')
on conflict (id) do nothing;

insert into public.businesses (id, owner_id, category_id, name, slug, timezone, status, is_published) values
  ('${BIZ_PUB_ID}', '${OWNER_ID}', '${CAT_ID}', 'Pub Race Biz', '${RUN_TAG}-pub', 'UTC', 'active', true),
  ('${BIZ_DEL_ID}', '${OWNER2_ID}', '${CAT_ID}', 'Del Race Biz', '${RUN_TAG}-del', 'UTC', 'active', true);

insert into public.business_members (id, business_id, user_id, role, display_name, is_active) values
  ('${STAFF_MEM_ID}', '${BIZ_PUB_ID}', '${STAFF_USER_ID}', 'staff', 'Race Staff', false),
  ('${STAFF_DEL_ID}', '${BIZ_DEL_ID}', '${STAFF_USER_ID}', 'staff', 'Del Staff', true);

insert into public.services (id, business_id, name, duration_minutes, mode, queue_prefix, is_active) values
  ('${SVC_ID}', '${BIZ_PUB_ID}', 'Race Queue Service', 10, 'both', 'R', true);
SQL

echo "[2/7] CT-1: Concurrent pending business inserts at count 2..."
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 <<SQL
insert into public.businesses (id, owner_id, category_id, name, slug, timezone, status) values
  ('${BIZ_PEND1_ID}', '${OWNER_ID}', '${CAT_ID}', 'CT Pending 1', '${RUN_TAG}-pend1', 'UTC', 'pending_verification'),
  ('${BIZ_PEND2_ID}', '${OWNER_ID}', '${CAT_ID}', 'CT Pending 2', '${RUN_TAG}-pend2', 'UTC', 'pending_verification');
SQL

(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct1_a.out" 2>&1
begin;
select set_config('request.jwt.claims', '{"sub":"${OWNER_ID}","role":"authenticated"}', true);
set local role authenticated;
insert into public.businesses (id, owner_id, category_id, name, slug, timezone)
values ('${BIZ_RACE_A_ID}', '${OWNER_ID}', '${CAT_ID}', 'CT Race A', '${RUN_TAG}-race-a', 'UTC');
commit;
SQL
) &
PID_A=$!

(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct1_b.out" 2>&1
begin;
select set_config('request.jwt.claims', '{"sub":"${OWNER_ID}","role":"authenticated"}', true);
set local role authenticated;
insert into public.businesses (id, owner_id, category_id, name, slug, timezone)
values ('${BIZ_RACE_B_ID}', '${OWNER_ID}', '${CAT_ID}', 'CT Race B', '${RUN_TAG}-race-b', 'UTC');
commit;
SQL
) &
PID_B=$!

set +e
wait "${PID_A}"
CT1_RC_A=$?
wait "${PID_B}"
CT1_RC_B=$?
set -e

fail_if_deadlock "${TMPDIR}/ct1_a.out" "${TMPDIR}/ct1_b.out"
CT1_COMMITS=$(grep -l "^COMMIT$" "${TMPDIR}/ct1_a.out" "${TMPDIR}/ct1_b.out" | wc -l | tr -d ' ')
CT1_P0001=$(grep -lE "^ERROR:[[:space:]]+P0001:" "${TMPDIR}/ct1_a.out" "${TMPDIR}/ct1_b.out" | wc -l | tr -d ' ')
CT1_LIMIT_MSG=$(grep -l "PENDING_BUSINESS_LIMIT" "${TMPDIR}/ct1_a.out" "${TMPDIR}/ct1_b.out" | wc -l | tr -d ' ')
CT1_COUNT=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select count(*) from public.businesses where owner_id='${OWNER_ID}' and status='pending_verification';")
if ! { [[ "${CT1_RC_A}" == "0" && "${CT1_RC_B}" != "0" ]] || [[ "${CT1_RC_A}" != "0" && "${CT1_RC_B}" == "0" ]]; } \
   || [[ "${CT1_COMMITS}" != "1" || "${CT1_P0001}" != "1" || "${CT1_LIMIT_MSG}" != "1" || "${CT1_COUNT}" != "3" ]]; then
  echo "CT-1 FAILED (rc_a=${CT1_RC_A}, rc_b=${CT1_RC_B}, commits=${CT1_COMMITS}, p0001=${CT1_P0001}, limit_msg=${CT1_LIMIT_MSG}, count=${CT1_COUNT})" >&2
  cat "${TMPDIR}/ct1_a.out" "${TMPDIR}/ct1_b.out" >&2
  exit 1
fi
echo "CT-1 PASSED (1 COMMIT, 1 P0001, pending count = 3)."

echo "[3/7] CT-5: Concurrent business unpublish vs staff activation..."
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 <<SQL
update public.businesses set is_published = true where id = '${BIZ_PUB_ID}';
insert into public.business_members (id, business_id, user_id, role, display_name, is_active)
values ('${STAFF_MEM_ID}', '${BIZ_PUB_ID}', '${STAFF_USER_ID}', 'staff', 'Race Staff', false)
on conflict (business_id, user_id) do update set is_active = false;
SQL

(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct5_unpub.out" 2>&1
begin;
update public.businesses set is_published = false where id = '${BIZ_PUB_ID}';
do \$\$ begin perform pg_advisory_xact_lock(${LOCK_NAMESPACE}, 5); perform pg_sleep(0.3); end \$\$;
commit;
SQL
) &
PID_UNPUB=$!

wait_for_advisory_barrier "${PID_UNPUB}" "5" "CT-5" "${TMPDIR}/ct5_unpub.out"
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct5_act.out" 2>&1
update public.business_members set is_active = true where id = '${STAFF_MEM_ID}';
SQL
wait_pid_checked "${PID_UNPUB}" "CT-5" "${TMPDIR}/ct5_unpub.out" "${TMPDIR}/ct5_act.out"

CT5_STALE=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select count(*) from public.business_public_staff where business_id='${BIZ_PUB_ID}';")
if [[ "${CT5_STALE}" != "0" ]]; then
  echo "CT-5 FAILED: stale projection rows remained (${CT5_STALE})" >&2
  exit 1
fi
echo "CT-5 PASSED (0 FK errors, 0 stale rows)."

echo "[4/7] CT-6: Concurrent business publish vs staff deletion (independent setup)..."
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 <<SQL
update public.businesses set is_published = false where id = '${BIZ_PUB_ID}';
insert into public.business_members (id, business_id, user_id, role, display_name, is_active)
values ('${STAFF_MEM_ID}', '${BIZ_PUB_ID}', '${STAFF_USER_ID}', 'staff', 'Race Staff', true)
on conflict (business_id, user_id) do update set is_active = true;
SQL

(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct6_del.out" 2>&1
begin;
delete from public.business_members where id = '${STAFF_MEM_ID}';
do \$\$ begin perform pg_advisory_xact_lock(${LOCK_NAMESPACE}, 6); perform pg_sleep(0.3); end \$\$;
commit;
SQL
) &
PID_DEL=$!

wait_for_advisory_barrier "${PID_DEL}" "6" "CT-6" "${TMPDIR}/ct6_del.out"
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct6_pub.out" 2>&1
update public.businesses set is_published = true where id = '${BIZ_PUB_ID}';
SQL
wait_pid_checked "${PID_DEL}" "CT-6" "${TMPDIR}/ct6_del.out" "${TMPDIR}/ct6_pub.out"

CT6_COUNT=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select count(*) from public.business_public_staff where business_id='${BIZ_PUB_ID}';")
CT6_HAS_DELETED=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select count(*) from public.business_public_staff where id='${STAFF_MEM_ID}';")
if [[ "${CT6_COUNT}" != "1" || "${CT6_HAS_DELETED}" != "0" ]]; then
  echo "CT-6 FAILED: expected 1 owner row and 0 deleted staff rows, got count=${CT6_COUNT}, deleted_present=${CT6_HAS_DELETED}" >&2
  exit 1
fi
echo "CT-6 PASSED (0 FK 23503 errors, 1 owner row present, deleted staff absent)."

echo "[5/7] CT-7: Concurrent business DELETE vs member UPDATE (controlled overlap & deadlock check)..."
(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct7_delbiz.out" 2>&1
begin;
delete from public.businesses where id = '${BIZ_DEL_ID}';
do \$\$ begin perform pg_advisory_xact_lock(${LOCK_NAMESPACE}, 7); perform pg_sleep(0.3); end \$\$;
commit;
SQL
) &
PID_DELBIZ=$!

wait_for_advisory_barrier "${PID_DELBIZ}" "7" "CT-7" "${TMPDIR}/ct7_delbiz.out"
set +e
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct7_updmem.out" 2>&1
update public.business_members set display_name = 'Updated During Delete' where id = '${STAFF_DEL_ID}';
SQL
CT7_UPD_STATUS=$?
set -e

wait_pid_checked "${PID_DELBIZ}" "CT-7" "${TMPDIR}/ct7_delbiz.out" "${TMPDIR}/ct7_updmem.out"
fail_if_deadlock "${TMPDIR}/ct7_updmem.out"
if [[ "${CT7_UPD_STATUS}" != "0" ]]; then
  echo "CT-7 FAILED with unexpected error on member update (rc=${CT7_UPD_STATUS}):" >&2
  cat "${TMPDIR}/ct7_updmem.out" >&2
  exit 1
fi
if ! grep -q "^UPDATE 0$" "${TMPDIR}/ct7_updmem.out"; then
  echo "CT-7 FAILED: expected concurrent update after business deletion to touch 0 rows:" >&2
  cat "${TMPDIR}/ct7_updmem.out" >&2
  exit 1
fi
CT7_REM=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select count(*) from public.business_public_staff where business_id='${BIZ_DEL_ID}';")
if [[ "${CT7_REM}" != "0" ]]; then
  echo "CT-7 FAILED: orphaned public staff rows after business deletion (${CT7_REM})" >&2
  exit 1
fi
echo "CT-7 PASSED (0 deadlock, 0 orphan projection rows)."

echo "[6/7] CT-2: Two concurrent admin ownership transfers targeting owner at 2 pending..."
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 <<SQL
insert into public.businesses (id, owner_id, category_id, name, slug, timezone, status) values
  ('${BIZ_TR_A_ID}', '${OWNER2_ID}', '${CAT_ID}', 'CT Transfer A', '${RUN_TAG}-tr-a', 'UTC', 'pending_verification'),
  ('${BIZ_TR_B_ID}', '${OWNER2_ID}', '${CAT_ID}', 'CT Transfer B', '${RUN_TAG}-tr-b', 'UTC', 'pending_verification');
delete from public.businesses where id in ('${BIZ_RACE_A_ID}', '${BIZ_RACE_B_ID}');
SQL

CT2_BEFORE=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select count(*) from public.businesses where owner_id='${OWNER_ID}' and status='pending_verification';")
if [[ "${CT2_BEFORE}" != "2" ]]; then
  echo "CT-2 SETUP FAILED: expected 2 pending before transfer, got ${CT2_BEFORE}" >&2
  exit 1
fi

(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct2_a.out" 2>&1
begin;
select set_config('request.jwt.claims', '{"sub":"${ADMIN_ID}","role":"authenticated","app_metadata":{"platform_role":"admin"}}', true);
set local role authenticated;
update public.businesses set owner_id = '${OWNER_ID}' where id = '${BIZ_TR_A_ID}';
commit;
SQL
) &
PID_TR_A=$!
(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct2_b.out" 2>&1
begin;
select set_config('request.jwt.claims', '{"sub":"${ADMIN_ID}","role":"authenticated","app_metadata":{"platform_role":"admin"}}', true);
set local role authenticated;
update public.businesses set owner_id = '${OWNER_ID}' where id = '${BIZ_TR_B_ID}';
commit;
SQL
) &
PID_TR_B=$!

set +e
wait "${PID_TR_A}"
CT2_RC_A=$?
wait "${PID_TR_B}"
CT2_RC_B=$?
set -e

fail_if_deadlock "${TMPDIR}/ct2_a.out" "${TMPDIR}/ct2_b.out"
CT2_COMMITS=$(grep -l "^COMMIT$" "${TMPDIR}/ct2_a.out" "${TMPDIR}/ct2_b.out" | wc -l | tr -d ' ')
CT2_P0001=$(grep -lE "^ERROR:[[:space:]]+P0001:" "${TMPDIR}/ct2_a.out" "${TMPDIR}/ct2_b.out" | wc -l | tr -d ' ')
CT2_LIMIT_MSG=$(grep -l "PENDING_BUSINESS_LIMIT" "${TMPDIR}/ct2_a.out" "${TMPDIR}/ct2_b.out" | wc -l | tr -d ' ')
CT2_COUNT=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select count(*) from public.businesses where owner_id='${OWNER_ID}' and status='pending_verification';")
if ! { [[ "${CT2_RC_A}" == "0" && "${CT2_RC_B}" != "0" ]] || [[ "${CT2_RC_A}" != "0" && "${CT2_RC_B}" == "0" ]]; } \
   || [[ "${CT2_COMMITS}" != "1" || "${CT2_P0001}" != "1" || "${CT2_LIMIT_MSG}" != "1" || "${CT2_COUNT}" != "3" ]]; then
  echo "CT-2 FAILED (rc_a=${CT2_RC_A}, rc_b=${CT2_RC_B}, commits=${CT2_COMMITS}, p0001=${CT2_P0001}, limit_msg=${CT2_LIMIT_MSG}, count=${CT2_COUNT})" >&2
  cat "${TMPDIR}/ct2_a.out" "${TMPDIR}/ct2_b.out" >&2
  exit 1
fi
echo "CT-2 PASSED (1 COMMIT, 1 P0001, pending count = 3)."

echo "[7/7] CT-8, CT-9 & CT-10: Queue overlapping SKIP LOCKED, close vs issue, and GUC/open/closed boundaries..."
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 <<SQL
insert into public.business_members (id, business_id, user_id, role, display_name, is_active)
values ('${STAFF_MEM_ID}', '${BIZ_PUB_ID}', '${STAFF_USER_ID}', 'staff', 'Race Staff', true)
on conflict (business_id, user_id) do update set is_active = true;
SQL
TICKET1_ID=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX <<SQL
begin;
set local role service_role;
select (public.issue_queue_ticket('${BIZ_PUB_ID}', '${SVC_ID}', null, 'Conc Walkin 1', null, null, 'walk_in_desk', null, null)).id;
commit;
SQL
)
sleep 0.05
TICKET2_ID=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX <<SQL
begin;
set local role service_role;
select (public.issue_queue_ticket('${BIZ_PUB_ID}', '${SVC_ID}', null, 'Conc Walkin 2', null, null, 'walk_in_desk', null, null)).id;
commit;
SQL
)
OWNER_MEM_ID=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select id from public.business_members where business_id='${BIZ_PUB_ID}' and user_id='${OWNER_ID}';")
SESSION_ID=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select session_id from public.queue_tickets where id='${TICKET1_ID}';")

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

# CT-8: Overlapping row locks exercising real FOR UPDATE SKIP LOCKED across 2 tickets + 3rd caller
(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -qtAX <<SQL >"${TMPDIR}/ct8_a.out" 2>&1
begin;
set local role service_role;
select coalesce((public.advance_queue_ticket('${BIZ_PUB_ID}', '${OWNER_MEM_ID}', '${SVC_ID}')).id::text, 'NONE');
do \$\$ begin perform pg_advisory_xact_lock(${LOCK_NAMESPACE}, 81); perform pg_sleep(0.8); end \$\$;
commit;
SQL
) &
PID_ADV1=$!
wait_for_advisory_barrier "${PID_ADV1}" "81" "CT-8 Session 1" "${TMPDIR}/ct8_a.out"

(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -qtAX <<SQL >"${TMPDIR}/ct8_b.out" 2>&1
begin;
set local role service_role;
select coalesce((public.advance_queue_ticket('${BIZ_PUB_ID}', '${OWNER_MEM_ID}', '${SVC_ID}')).id::text, 'NONE') || '|' || case when exists(select 1 from pg_locks where locktype = 'advisory' and classid = ${LOCK_NAMESPACE} and objid = 81 and granted) then 'overlap' else 'no_overlap' end;
do \$\$ begin perform pg_advisory_xact_lock(${LOCK_NAMESPACE}, 82); perform pg_sleep(0.6); end \$\$;
commit;
SQL
) &
PID_ADV2=$!
wait_for_advisory_barrier "${PID_ADV2}" "82" "CT-8 Session 2" "${TMPDIR}/ct8_b.out"

(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -qtAX <<SQL >"${TMPDIR}/ct8_c.out" 2>&1
begin;
set local role service_role;
select coalesce((public.advance_queue_ticket('${BIZ_PUB_ID}', '${OWNER_MEM_ID}', '${SVC_ID}')).id::text, 'NONE') || '|' || case when exists(select 1 from pg_locks where locktype = 'advisory' and classid = ${LOCK_NAMESPACE} and objid = 81 and granted) and exists(select 1 from pg_locks where locktype = 'advisory' and classid = ${LOCK_NAMESPACE} and objid = 82 and granted) then 'overlap' else 'no_overlap' end;
commit;
SQL
) &
PID_ADV3=$!

wait_pid_checked "${PID_ADV1}" "CT-8 Session 1" "${TMPDIR}/ct8_a.out"
wait_pid_checked "${PID_ADV2}" "CT-8 Session 2" "${TMPDIR}/ct8_b.out"
wait_pid_checked "${PID_ADV3}" "CT-8 Session 3" "${TMPDIR}/ct8_c.out"

CT8_A_LINES=$(wc -l < "${TMPDIR}/ct8_a.out" | tr -d ' ')
CT8_B_LINES=$(wc -l < "${TMPDIR}/ct8_b.out" | tr -d ' ')
CT8_C_LINES=$(wc -l < "${TMPDIR}/ct8_c.out" | tr -d ' ')
CT8_A_VAL=$(cat "${TMPDIR}/ct8_a.out")
CT8_B_VAL=$(cat "${TMPDIR}/ct8_b.out")
CT8_C_VAL=$(cat "${TMPDIR}/ct8_c.out")
CT8_T1_STATUS=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select status::text from public.queue_tickets where id='${TICKET1_ID}';")
CT8_T2_STATUS=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select status::text from public.queue_tickets where id='${TICKET2_ID}';")

if [[ "${CT8_A_LINES}" != "1" || "${CT8_B_LINES}" != "1" || "${CT8_C_LINES}" != "1" ]] \
   || [[ "${CT8_A_VAL}" != "${TICKET1_ID}" || "${CT8_B_VAL}" != "${TICKET2_ID}|overlap" || "${CT8_C_VAL}" != "NONE|overlap" ]] \
   || [[ "${CT8_T1_STATUS}" != "called" || "${CT8_T2_STATUS}" != "called" ]]; then
  echo "CT-8 FAILED (a='${CT8_A_VAL}' lines=${CT8_A_LINES}, b='${CT8_B_VAL}' lines=${CT8_B_LINES}, c='${CT8_C_VAL}' lines=${CT8_C_LINES}, t1=${CT8_T1_STATUS}, t2=${CT8_T2_STATUS})" >&2
  cat "${TMPDIR}/ct8_a.out" "${TMPDIR}/ct8_b.out" "${TMPDIR}/ct8_c.out" >&2
  exit 1
fi

# CT-9: Concurrent close vs issue_queue_ticket() (exact SQLSTATE 22023)
(
  psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose <<SQL >"${TMPDIR}/ct9_close.out" 2>&1
begin;
update public.queue_sessions set status = 'closed', closed_at = now() + interval '1 minute' where id = '${SESSION_ID}';
do \$\$ begin perform pg_advisory_xact_lock(${LOCK_NAMESPACE}, 9); perform pg_sleep(0.3); end \$\$;
commit;
SQL
) &
PID_CLOSE=$!

wait_for_advisory_barrier "${PID_CLOSE}" "9" "CT-9" "${TMPDIR}/ct9_close.out"
set +e
psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -qtAX <<SQL >"${TMPDIR}/ct9_issue.out" 2>&1
begin;
set local role service_role;
select (public.issue_queue_ticket('${BIZ_PUB_ID}', '${SVC_ID}', null, 'Late Walkin', null, null, 'walk_in_desk', null, null)).id;
commit;
SQL
CT9_ISSUE_STATUS=$?
set -e

wait_pid_checked "${PID_CLOSE}" "CT-9" "${TMPDIR}/ct9_close.out"
fail_if_deadlock "${TMPDIR}/ct9_issue.out"

CT9_SEQ=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select last_ticket_seq from public.queue_sessions where id='${SESSION_ID}';")
CT9_TICKETS=$(psql "${LOCAL_TEST_DB_URL}" -v ON_ERROR_STOP=1 -qtAX -c "select count(*) from public.queue_tickets where session_id='${SESSION_ID}';")
if [[ "${CT9_ISSUE_STATUS}" == "0" ]] || [[ "${CT9_SEQ}" != "2" ]] || [[ "${CT9_TICKETS}" != "2" ]] || ! grep -qE "^ERROR:[[:space:]]+22023:" "${TMPDIR}/ct9_issue.out" || ! grep -qi "Queue session is currently closed" "${TMPDIR}/ct9_issue.out"; then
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
