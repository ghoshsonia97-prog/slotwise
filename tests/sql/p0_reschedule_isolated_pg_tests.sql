-- ============================================================================
-- Slotwise — Isolated Local PostgreSQL 17 Regression Tests for P0 Bug 2
-- Targets: public.reschedule_appointment & public.book_appointment parity
--
-- SAFETY GUARD:
--   Requires: -v ON_ERROR_STOP=1 and SET LOCAL app.allow_disposable_test_run = 'on'
--   Runs entirely inside BEGIN ... ROLLBACK on an isolated local database.
--   NEVER execute against production or staging Supabase.
-- ============================================================================

begin;

set local app.allow_disposable_test_run = 'on';

do $$
declare
  v_guard text := pg_catalog.current_setting('app.allow_disposable_test_run', true);
begin
  if v_guard is distinct from 'on' then
    raise exception 'ABORT: Set app.allow_disposable_test_run = on on an isolated local DB';
  end if;
  if exists (select 1 from pg_roles where rolname in ('supabase_admin', 'authenticator') and rolsuper) then
    null;
  end if;
end $$;

do $$
declare
  v_cat_id uuid;
  v_owner_id uuid := 'f0010000-0000-4000-8000-000000000001'::uuid;
  v_staff_u_id uuid := 'f0010000-0000-4000-8000-000000000002'::uuid;
  v_cust_id uuid := 'f0010000-0000-4000-8000-000000000003'::uuid;
  v_biz_id uuid;
  v_owner_member_id uuid;
  v_staff_member_id uuid;
  v_service_id uuid;
  v_apt1 public.appointments%rowtype;
  v_apt2 public.appointments%rowtype;
  v_resched public.appointments%rowtype;
  v_day date := (now() at time zone 'Asia/Kolkata')::date + 2;
  v_slot_1000 timestamptz := ((v_day::text || ' 10:00:00')::timestamp at time zone 'Asia/Kolkata');
  v_slot_1100 timestamptz := ((v_day::text || ' 11:00:00')::timestamp at time zone 'Asia/Kolkata');
  v_slot_1200 timestamptz := ((v_day::text || ' 12:00:00')::timestamp at time zone 'Asia/Kolkata');
  v_slot_1300 timestamptz := ((v_day::text || ' 13:00:00')::timestamp at time zone 'Asia/Kolkata');
  v_slot_1400 timestamptz := ((v_day::text || ' 14:00:00')::timestamp at time zone 'Asia/Kolkata');
  v_slot_2100 timestamptz := ((v_day::text || ' 21:00:00')::timestamp at time zone 'Asia/Kolkata');
  v_slot_soon timestamptz := now() + interval '15 minutes';
  v_slot_far timestamptz := ((v_day + 45)::text || ' 10:00:00')::timestamp at time zone 'Asia/Kolkata';
  v_caught boolean;
begin
  -- Verify function privilege boundary: service_role only
  if pg_catalog.has_function_privilege('anon', 'public.reschedule_appointment(uuid, timestamptz, uuid)', 'EXECUTE')
     or pg_catalog.has_function_privilege('authenticated', 'public.reschedule_appointment(uuid, timestamptz, uuid)', 'EXECUTE') then
    raise exception 'SECURITY FAILURE: anon or authenticated can execute reschedule_appointment';
  end if;

  select id into v_cat_id from public.categories where is_active = true limit 1;

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    confirmation_token, recovery_token, email_change_token_new, email_change,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at, is_sso_user, is_anonymous
  ) values
    ('00000000-0000-0000-0000-000000000000', v_owner_id, 'authenticated', 'authenticated', 'resched-owner@test.invalid', '', now(), '', '', '', '', '{"platform_role":"user"}'::jsonb, '{"full_name":"Resched Owner"}'::jsonb, now(), now(), false, false),
    ('00000000-0000-0000-0000-000000000000', v_staff_u_id, 'authenticated', 'authenticated', 'resched-staff@test.invalid', '', now(), '', '', '', '', '{"platform_role":"user"}'::jsonb, '{"full_name":"Resched Staff"}'::jsonb, now(), now(), false, false),
    ('00000000-0000-0000-0000-000000000000', v_cust_id, 'authenticated', 'authenticated', 'resched-cust@test.invalid', '', now(), '', '', '', '', '{"platform_role":"user"}'::jsonb, '{"full_name":"Resched Cust"}'::jsonb, now(), now(), false, false);

  insert into public.businesses (
    owner_id, category_id, name, slug, timezone, status, is_published,
    auto_confirm_bookings, min_booking_notice_minutes, max_booking_advance_days,
    approved_at, approved_by
  ) values (
    v_owner_id, v_cat_id, 'Reschedule Audit Clinic', 'reschedule-audit-clinic',
    'Asia/Kolkata', 'active', true, true, 60, 14, now(), v_owner_id
  ) returning id into v_biz_id;

  select id into v_owner_member_id from public.business_members where business_id = v_biz_id and user_id = v_owner_id;

  insert into public.business_members (business_id, user_id, role, display_name, is_active)
  values (v_biz_id, v_staff_u_id, 'staff', 'Resched Staff', true)
  returning id into v_staff_member_id;

  -- Open all 7 days 09:00..18:00
  insert into public.business_hours (business_id, day_of_week, is_closed, open_time, close_time)
  select v_biz_id, d, false, '09:00'::time, '18:00'::time
  from generate_series(0, 6) as d;

  insert into public.services (business_id, name, duration_minutes, buffer_before_minutes, buffer_after_minutes, price, currency, mode, is_active)
  values (v_biz_id, 'Consult 30m', 30, 0, 15, 0, 'INR', 'both', true)
  returning id into v_service_id;

  -- Test 10 & Test 2 & Test 3: Booking works WITHOUT staff_services or staff_schedules, and rescheduling WITHOUT both succeeds
  select * into v_apt1 from public.book_appointment(
    v_biz_id, v_service_id, v_staff_member_id, v_cust_id,
    'Cust One', 'c1@test.invalid', '+9100000001', v_slot_1000, 'initial'
  );
  if v_apt1.id is null or v_apt1.status <> 'confirmed' then
    raise exception 'Expected book_appointment without staff schedules/services to confirm';
  end if;

  select * into v_resched from public.reschedule_appointment(v_apt1.id, v_slot_1100, v_staff_member_id);
  if v_resched.start_at <> v_slot_1100 then
    raise exception 'Expected reschedule without staff_services or staff_schedules to succeed';
  end if;

  -- Test 4: Reschedule outside business_hours -> SQLSTATE 22023
  v_caught := false;
  begin
    perform public.reschedule_appointment(v_apt1.id, v_slot_2100, v_staff_member_id);
  exception when sqlstate '22023' then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'Expected reschedule outside business hours to raise 22023';
  end if;

  -- Test 5: Reschedule inside minimum booking notice (60m) -> SQLSTATE 22023
  v_caught := false;
  begin
    perform public.reschedule_appointment(v_apt1.id, v_slot_soon, v_staff_member_id);
  exception when sqlstate '22023' then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'Expected reschedule inside minimum notice to raise 22023';
  end if;

  -- Test 6: Reschedule beyond max advance (14d) -> SQLSTATE 22023
  v_caught := false;
  begin
    perform public.reschedule_appointment(v_apt1.id, v_slot_far, v_staff_member_id);
  exception when sqlstate '22023' then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'Expected reschedule beyond max advance days to raise 22023';
  end if;

  -- Test 7: Reschedule into occupied slot (overlap with v_apt2) -> SQLSTATE 23P01
  select * into v_apt2 from public.book_appointment(
    v_biz_id, v_service_id, v_staff_member_id, v_cust_id,
    'Cust Two', 'c2@test.invalid', '+9100000002', v_slot_1300, 'second'
  );
  v_caught := false;
  begin
    perform public.reschedule_appointment(v_apt1.id, v_slot_1300, v_staff_member_id);
  exception when sqlstate '23P01' then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'Expected reschedule into occupied slot to raise 23P01';
  end if;

  -- Test 1: Explicit staff_schedules and staff_services enforcement
  insert into public.staff_services (business_id, staff_id, service_id)
  values (v_biz_id, v_staff_member_id, v_service_id);

  insert into public.staff_schedules (business_id, staff_id, day_of_week, start_time, end_time)
  values (v_biz_id, v_staff_member_id, extract(dow from (v_day::timestamp))::smallint, '10:00'::time, '13:00'::time);

  -- Outside explicit shift (14:00) must fail with 23P01
  v_caught := false;
  begin
    perform public.reschedule_appointment(v_apt1.id, v_slot_1400, v_staff_member_id);
  exception when sqlstate '23P01' then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'Expected reschedule outside explicit staff schedule to raise 23P01';
  end if;

  -- Unassigned owner member rejected once staff_services has explicit assignments -> 23P01
  v_caught := false;
  begin
    perform public.reschedule_appointment(v_apt1.id, v_slot_1200, v_owner_member_id);
  exception when sqlstate '23P01' then
    v_caught := true;
  end;
  if not v_caught then
    raise exception 'Expected unassigned staff to be rejected once staff_services is populated';
  end if;

  -- Inside explicit shift (12:00) for assigned staff succeeds
  select * into v_resched from public.reschedule_appointment(v_apt1.id, v_slot_1200, v_staff_member_id);
  if v_resched.start_at <> v_slot_1200 then
    raise exception 'Expected reschedule inside explicit shift to succeed';
  end if;
end $$;

rollback;
