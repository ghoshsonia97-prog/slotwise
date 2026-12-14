-- ============================================================================
-- Phase 1B-2 Isolated PostgreSQL Integration Test Harness (Disposable DB Only)
--
-- NEVER RUN AGAINST PRODUCTION (ebxsmlcukmywxjsvjuzi).
-- Executes inside an explicit rollback transaction (BEGIN ... ROLLBACK) against
-- a local disposable Postgres/Supabase instance that has migrations 01-14B loaded.
--
-- Covers Testing Requirements:
--   1. Positive tests for permitted operations
--   2. Negative tests for unauthorized operations
--   3. RLS and privilege tests
--   4. Trigger ordering verification
--   5. Queue lifecycle transitions
--   6. Same-status mutation tests
--   7. Terminal-state immutability tests
--   8. Business/member/projection synchronization tests
--   10. Closed queue-session maintenance exception tests
--   (Requirement 9: true two-session concurrency tests live in
--    tests/sql/phase_1b2_two_session_concurrency.sh.)
-- ============================================================================

begin;

-- Safety guard: fail closed unless running with explicit opt-in GUC AND an
-- explicitly approved local storage_origin ('http://127.0.0.1:54321' or
-- 'http://localhost:54321').
-- Note: The custom GUC is strictly an opt-in and never proof of DB identity.
-- Missing, NULL, empty, whitespace-only, malformed, hosted, staging, and
-- production project origins are all explicitly rejected.
do $$
declare
  v_origin text;
begin
  if pg_catalog.current_setting('app.allow_disposable_test_run', true) is distinct from 'on' then
    raise exception 'REFUSED: app.allow_disposable_test_run = ''on'' opt-in is required on a disposable local DB';
  end if;

  select value
  into strict v_origin
  from private.platform_config
  where key = 'storage_origin';

  if v_origin is null or char_length(v_origin) = 0 or v_origin ~ '[[:space:]]' then
    raise exception 'REFUSED: private.platform_config storage_origin is NULL, empty, or contains whitespace';
  end if;

  if v_origin like '%ebxsmlcukmywxjsvjuzi%' then
    raise exception 'REFUSED: Production project storage_origin is explicitly forbidden (%)', v_origin;
  end if;

  if v_origin not in (
    'http://127.0.0.1:54321',
    'http://localhost:54321'
  ) then
    raise exception 'REFUSED: Unexpected or non-local storage_origin (%)', v_origin;
  end if;

  update private.platform_config
  set value = 'http://127.0.0.1:54321'
  where key = 'storage_origin';
exception
  when no_data_found or too_many_rows then
    raise exception 'REFUSED: Unable to read unique private.platform_config storage_origin row';
end $$;

-- Seed disposable auth users & profiles (runs as postgres inside rollback txn)
do $$
declare
  v_cat_id uuid := gen_random_uuid();
  v_owner_id uuid := '11111111-1111-4111-8111-111111111111';
  v_other_owner_id uuid := '22222222-2222-4222-8222-222222222222';
  v_staff_user_id uuid := '33333333-3333-4333-8333-333333333333';
  v_customer_id uuid := '44444444-4444-4444-8444-444444444444';
  v_admin_id uuid := '55555555-5555-4555-8555-555555555555';
  v_other_staff_user_id uuid := '66666666-6666-4666-8666-666666666666';
  v_biz_id uuid;
  v_biz2_id uuid;
  v_biz3_id uuid;
  v_biz_extra_id uuid;
  v_owner_member_id uuid;
  v_staff_member_id uuid;
  v_other_staff_member_id uuid;
  v_service_id uuid;
  v_session_id uuid;
  v_ticket public.queue_tickets%rowtype;
  v_count integer;
  v_rejected boolean;
  v_err_msg text;
  v_msg text;
  v_trigger_order text[];
  v_view_cols text[];
begin
  insert into public.categories (id, slug, name, sort_order)
  values (v_cat_id, 'test-clinic-' || extract(epoch from now())::bigint::text, 'Test Clinic', 99);

  insert into auth.users (id, email)
  values
    (v_owner_id, 'owner@test.local'),
    (v_other_owner_id, 'owner2@test.local'),
    (v_staff_user_id, 'staff@test.local'),
    (v_customer_id, 'customer@test.local'),
    (v_admin_id, 'admin@test.local'),
    (v_other_staff_user_id, 'staff2@test.local')
  on conflict (id) do nothing;

  insert into public.profiles (id, email, full_name)
  values
    (v_owner_id, 'owner@test.local', 'Owner One'),
    (v_other_owner_id, 'owner2@test.local', 'Owner Two'),
    (v_staff_user_id, 'staff@test.local', 'Staff One'),
    (v_customer_id, 'customer@test.local', 'Customer One'),
    (v_admin_id, 'admin@test.local', 'Admin One'),
    (v_other_staff_user_id, 'staff2@test.local', 'Staff Two')
  on conflict (id) do nothing;

  -- ==========================================================================
  -- 4. TRIGGER ORDERING VERIFICATION (alphabetical BEFORE UPDATE/INSERT)
  -- ==========================================================================
  select array_agg(tgname order by tgname)
  into v_trigger_order
  from pg_trigger
  where tgrelid = 'public.businesses'::regclass
    and not tgisinternal
    and (tgtype & 2) <> 0; -- BEFORE triggers

  if v_trigger_order is distinct from array[
    'businesses_protect_admin_fields',
    'businesses_set_updated_at',
    'businesses_validate_media_urls',
    'businesses_z_enforce_pending_limit'
  ] then
    raise exception 'Unexpected businesses BEFORE trigger order: %', v_trigger_order;
  end if;

  -- ==========================================================================
  -- 3. RLS AND PRIVILEGE TESTS
  -- ==========================================================================
  -- 3a. Verify direct access revocations on private.platform_config & helpers
  if has_table_privilege('authenticated', 'private.platform_config', 'SELECT')
     or has_table_privilege('service_role', 'private.platform_config', 'SELECT')
     or has_function_privilege('authenticated', 'private.is_valid_business_media_url(text, uuid)', 'EXECUTE')
     or has_function_privilege('service_role', 'private.is_valid_business_media_url(text, uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.validate_business_media_urls()', 'EXECUTE') then
    raise exception 'Privilege leakage detected on media helper/config';
  end if;

  -- 3b. Verify business_members insert & anon select revoked; queue_tickets insert revoked
  if has_table_privilege('anon', 'public.business_members', 'SELECT')
     or has_table_privilege('authenticated', 'public.business_members', 'INSERT')
     or has_table_privilege('authenticated', 'public.queue_tickets', 'INSERT')
     or has_table_privilege('service_role', 'public.business_public_profiles', 'INSERT')
     or has_table_privilege('service_role', 'public.business_public_staff', 'INSERT') then
    raise exception 'Direct table write/read grant leakage detected';
  end if;

  -- 3c. Verify public_business_staff column order preserved verbatim
  select array_agg(column_name || ':' || udt_name order by ordinal_position)
  into v_view_cols
  from information_schema.columns
  where table_schema = 'public' and table_name = 'public_business_staff';

  if v_view_cols is distinct from array[
    'id:uuid',
    'business_id:uuid',
    'display_name:text',
    'job_title:text',
    'counter_label:text',
    'is_accepting_queue:bool'
  ] then
    raise exception 'public_business_staff column contract drifted: %', v_view_cols;
  end if;

  -- ==========================================================================
  -- 1 & 2. POSITIVE / NEGATIVE BUSINESS, PENDING LIMIT, & MEDIA URL TESTS
  -- ==========================================================================
  -- Authenticated owner registers 3 pending businesses (max allowed)
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner_id, 'role', 'authenticated')::text, true);
  set local role authenticated;

  insert into public.businesses (owner_id, category_id, name, slug, timezone)
  values (v_owner_id, v_cat_id, 'Biz One', 'biz-one-test-14ab', 'UTC')
  returning id into v_biz_id;

  insert into public.businesses (owner_id, category_id, name, slug, timezone)
  values (v_owner_id, v_cat_id, 'Biz Two', 'biz-two-test-14ab', 'UTC')
  returning id into v_biz2_id;

  insert into public.businesses (owner_id, category_id, name, slug, timezone)
  values (v_owner_id, v_cat_id, 'Biz Three', 'biz-three-test-14ab', 'UTC')
  returning id into v_biz3_id;

  -- Negative: 4th pending registration rejected with P0001 (PENDING_BUSINESS_LIMIT)
  v_rejected := false;
  v_err_msg := null;
  begin
    insert into public.businesses (owner_id, category_id, name, slug, timezone)
    values (v_owner_id, v_cat_id, 'Biz Four', 'biz-four-test-14ab', 'UTC');
  exception when sqlstate 'P0001' then
    get stacked diagnostics v_err_msg = MESSAGE_TEXT;
    v_rejected := true;
  end;

  if not v_rejected or coalesce(v_err_msg, '') not like '%PENDING_BUSINESS_LIMIT%' then
    raise exception 'Expected PENDING_BUSINESS_LIMIT (P0001) failure for 4th pending insert, got rejected=%, msg=%',
      v_rejected, coalesce(v_err_msg, '<none>');
  end if;

  -- Positive: updating description on pending #3 succeeds at 3/3 cap
  update public.businesses set description = 'Still pending' where id = v_biz3_id;

  -- Negative: non-admin owner cannot approve, publish, or move ownership
  begin
    update public.businesses set status = 'active' where id = v_biz_id;
    raise exception 'Owner should not self-approve';
  exception when sqlstate '42501' then
    null;
  end;

  begin
    update public.businesses set owner_id = v_other_owner_id where id = v_biz_id;
    raise exception 'Owner should not transfer owner_id directly';
  exception when sqlstate '42501' then
    null;
  end;

  -- Negative: external/lookalike/cross-tenant media URLs rejected
  for v_msg in select unnest(array[
    'https://evil.example/storage/v1/object/public/business-logos/' || v_biz_id::text || '/logo.png',
    'http://127.0.0.1:54321.evil.com/storage/v1/object/public/business-logos/' || v_biz_id::text || '/logo.png',
    'https://127.0.0.1:54321/storage/v1/object/public/user-avatars/' || v_biz_id::text || '/logo.png',
    'http://127.0.0.1:54321/storage/v1/object/public/business-logos/' || v_biz2_id::text || '/logo.png',
    'http://127.0.0.1:54321/storage/v1/object/public/business-logos/' || v_biz_id::text || '/logo.png?x=1',
    'http://127.0.0.1:54321/storage/v1/object/public/business-logos/' || v_biz_id::text || '/../other.png'
  ]) loop
    begin
      update public.businesses set logo_url = v_msg where id = v_biz_id;
      raise exception 'Malicious media URL should fail: %', v_msg;
    exception when sqlstate '22023' then
      get stacked diagnostics v_err_msg = MESSAGE_TEXT;
      if v_err_msg not ilike '%Invalid business logo_url%' then
        raise exception 'Unexpected 22023 reason for media URL %: %', v_msg, v_err_msg;
      end if;
    end;
  end loop;

  -- Positive: exact configured origin + bucket + own business folder succeeds
  update public.businesses
  set logo_url = 'http://127.0.0.1:54321/storage/v1/object/public/business-logos/' || v_biz_id::text || '/logo-123.webp'
  where id = v_biz_id;

  -- Negative: direct owner INSERT into business_members is denied (Decision #2)
  begin
    insert into public.business_members (business_id, user_id, role, display_name)
    values (v_biz_id, v_staff_user_id, 'staff', 'Rogue Attach');
    raise exception 'Direct owner INSERT into business_members should fail';
  exception when sqlstate '42501' then
    null;
  end;

  -- Admin approval + publish flow & ownership-transfer cap check
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', v_admin_id, 'role', 'authenticated', 'app_metadata', json_build_object('platform_role', 'admin'))::text,
    true
  );

  -- Approve v_biz_id (remains unpublished until owner publishes)
  update public.businesses
  set status = 'active', approved_at = now(), approved_by = v_admin_id
  where id = v_biz_id;

  -- Approve another business for v_other_owner_id using service_role bypass, then test admin transfer cap
  reset role;
  insert into public.businesses (owner_id, category_id, name, slug, timezone, status, is_published)
  values (v_other_owner_id, v_cat_id, 'Other Active Biz', 'other-active-14ab', 'UTC', 'active', true)
  returning id into v_biz_extra_id;

  -- Invite/service_role attaches staff members cleanly (Decision #2 controlled workflow)
  insert into public.business_members (business_id, user_id, role, display_name, job_title, counter_label)
  values (v_biz_id, v_staff_user_id, 'staff', 'Dr. Staff', null, null)
  returning id into v_staff_member_id;

  -- Note: businesses_after_insert (on_business_created) already creates the owner row for v_other_owner_id.
  -- Attach a separate user (v_other_staff_user_id) as staff of v_biz_extra_id.
  insert into public.business_members (business_id, user_id, role, display_name)
  values (v_biz_extra_id, v_other_staff_user_id, 'staff', 'Other Staff')
  returning id into v_other_staff_member_id;

  select id into v_owner_member_id
  from public.business_members
  where business_id = v_biz_id and user_id = v_owner_id;

  -- ==========================================================================
  -- 8. BUSINESS / MEMBER / PROJECTION SYNCHRONIZATION TESTS
  -- ==========================================================================
  -- Active but unpublished -> zero rows in business_public_profiles & business_public_staff
  select count(*) into v_count from public.business_public_staff where business_id = v_biz_id;
  if v_count <> 0 then
    raise exception 'Unpublished business must not expose staff projection rows (got %)', v_count;
  end if;

  -- Owner publishes v_biz_id -> projection syncs both owner and nullable-column staff
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner_id, 'role', 'authenticated')::text, true);
  set local role authenticated;

  update public.businesses set is_published = true where id = v_biz_id;

  select count(*) into v_count from public.business_public_staff where business_id = v_biz_id;
  if v_count <> 2 then
    raise exception 'Expected 2 public staff rows upon publish, got %', v_count;
  end if;

  -- Owner updates staff profile (nullable columns preserved) & toggles deactivation
  update public.business_members
  set display_name = 'Dr. Staff Updated', job_title = 'Specialist', is_active = true
  where id = v_staff_member_id;

  update public.business_members set is_active = false where id = v_staff_member_id;
  select count(*) into v_count from public.business_public_staff where id = v_staff_member_id;
  if v_count <> 0 then
    raise exception 'Deactivated staff must be purged from public staff projection';
  end if;

  -- Reactivate for queue tests
  update public.business_members set is_active = true where id = v_staff_member_id;

  -- Unpublish -> projection purged; republish -> restored
  update public.businesses set is_published = false where id = v_biz_id;
  select count(*) into v_count from public.business_public_staff where business_id = v_biz_id;
  if v_count <> 0 then
    raise exception 'Unpublish must purge public staff projection';
  end if;

  update public.businesses set is_published = true where id = v_biz_id;
  select count(*) into v_count from public.business_public_staff where business_id = v_biz_id;
  if v_count <> 2 then
    raise exception 'Republish must restore active staff projection';
  end if;

  -- Negative: owner cannot escalate staff to owner, swap user_id, move business_id, or deactivate sole owner
  begin
    update public.business_members set role = 'owner' where id = v_staff_member_id;
    raise exception 'Owner role escalation should fail';
  exception when sqlstate '42501' then
    null;
  end;

  begin
    update public.business_members set user_id = v_customer_id where id = v_owner_member_id;
    raise exception 'user_id swap should fail';
  exception when sqlstate '42501' then
    null;
  end;

  begin
    update public.business_members set business_id = v_biz2_id where id = v_staff_member_id;
    raise exception 'business_id move should fail';
  exception when sqlstate '42501' then
    null;
  end;

  begin
    update public.business_members set is_active = false where id = v_owner_member_id;
    raise exception 'Sole active owner deactivation should fail';
  exception when sqlstate '23514' then
    null;
  end;

  -- Customer sees 0 rows in public.business_members (anon/customer lockdown)
  perform set_config('request.jwt.claims', json_build_object('sub', v_customer_id, 'role', 'authenticated')::text, true);
  select count(*) into v_count from public.business_members where business_id = v_biz_id;
  if v_count <> 0 then
    raise exception 'Customer must not read business_members directly';
  end if;

  -- Platform admin promotes staff to co-owner; co-owner must NOT deactivate or delete primary owner (P2-1)
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', v_admin_id, 'role', 'authenticated', 'app_metadata', json_build_object('platform_role', 'admin'))::text,
    true
  );
  update public.business_members set role = 'owner' where id = v_staff_member_id;

  perform set_config('request.jwt.claims', json_build_object('sub', v_staff_user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;

  begin
    update public.business_members set is_active = false where id = v_owner_member_id;
    raise exception 'Co-owner deactivation of primary businesses.owner_id must fail';
  exception when sqlstate '42501' then
    null;
  end;

  begin
    delete from public.business_members where id = v_owner_member_id;
    raise exception 'Co-owner deletion of primary businesses.owner_id must fail';
  exception when sqlstate '42501' then
    null;
  end;

  -- Non-primary member deactivation by co-owner succeeds (and admin restores staff role)
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', v_admin_id, 'role', 'authenticated', 'app_metadata', json_build_object('platform_role', 'admin'))::text,
    true
  );
  update public.business_members set role = 'staff' where id = v_staff_member_id;

  -- Suspended business rejects authenticated owner member updates (P3-3)
  reset role;
  update public.businesses set status = 'suspended' where id = v_biz_extra_id;
  select count(*) into v_count
  from public.businesses
  where id = v_biz_extra_id and status = 'suspended' and is_published = false;
  if v_count <> 1 then
    raise exception 'SEC-L4: service_role suspension must clear is_published = false';
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_other_owner_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    update public.business_members set display_name = 'Blocked While Suspended' where id = v_other_staff_member_id;
    raise exception 'Owner member update on suspended business must fail';
  exception when sqlstate '42501' then
    null;
  end;
  reset role;

  -- ==========================================================================
  -- 5, 6, 7 & 10. QUEUE LIFECYCLE, SAME-STATUS, TERMINAL, & MAINTENANCE TESTS
  -- ==========================================================================
  insert into public.services (business_id, name, duration_minutes, mode, queue_prefix, is_active)
  values (v_biz_id, 'Walk-in Consult', 15, 'both', 'A', true)
  returning id into v_service_id;

  set local role service_role;
  select * into v_ticket
  from public.issue_queue_ticket(
    v_biz_id, v_service_id, v_customer_id, 'Customer One', 'c@test.local', null, 'walk_in_online', null, null
  );
  v_session_id := v_ticket.session_id;

  -- Advance via RPC: waiting -> called
  select * into v_ticket
  from public.advance_queue_ticket(v_biz_id, v_staff_member_id, v_service_id);
  if v_ticket.status <> 'called' or v_ticket.called_at is null then
    raise exception 'advance_queue_ticket failed to transition ticket to called';
  end if;

  -- Switch to business staff role
  perform set_config('request.jwt.claims', json_build_object('sub', v_staff_user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;

  -- 6. Same-status note edit on called ticket succeeds; tampering called_at fails
  update public.queue_tickets set notes = 'Waiting at front desk' where id = v_ticket.id;

  begin
    update public.queue_tickets set called_at = now() + interval '1 minute' where id = v_ticket.id;
    raise exception 'Same-status called_at edit must fail';
  exception when sqlstate '42501' then
    null;
  end;

  -- Decision #3: called -> waiting without clearing called_at/assigned_staff_id must fail
  begin
    update public.queue_tickets set status = 'waiting' where id = v_ticket.id;
    raise exception 'Reset to waiting without clearing called_at & assigned_staff_id must fail';
  exception when sqlstate '22023' then
    null;
  end;

  -- Positive reset: called -> waiting explicitly clearing called_at & assigned_staff_id
  update public.queue_tickets
  set status = 'waiting', called_at = null, assigned_staff_id = null
  where id = v_ticket.id;

  -- Cross-business staff assignment rejected
  begin
    update public.queue_tickets
    set status = 'called', assigned_staff_id = v_other_staff_member_id, called_at = now()
    where id = v_ticket.id;
    raise exception 'Cross-business staff assignment must fail';
  exception when sqlstate '22023' then
    null;
  end;

  -- waiting -> called -> skipped -> called (preserving >= old.called_at) -> serving -> completed
  update public.queue_tickets
  set status = 'called', assigned_staff_id = v_staff_member_id, called_at = now()
  where id = v_ticket.id;

  -- P1-1: Deactivate assigned staff AFTER moving a ticket into serving; verify:
  --   1) deactivated staff user updates 0 rows via RLS USING filter (not found), and direct INSERT fails (42501)
  --   2) active owner completes the ticket WITHOUT modifying assigned_staff_id
  --   3) re-calling a skipped ticket still assigned to deactivated staff fails (22023) unless reassigned
  update public.queue_tickets
  set status = 'serving', serving_started_at = now() + interval '1 second'
  where id = v_ticket.id;

  reset role;
  update public.business_members set is_active = false where id = v_staff_member_id;

  perform set_config('request.jwt.claims', json_build_object('sub', v_staff_user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    update public.queue_tickets set notes = 'Inactive staff attempt' where id = v_ticket.id;
    -- RLS USING silently filters 0 rows on UPDATE for deactivated staff
    if found then
      raise exception 'Deactivated staff must not update queue_tickets';
    end if;
  exception when sqlstate '42501' then
    null;
  end;

  -- Verify direct INSERT by deactivated/active staff fails with explicit 42501
  begin
    insert into public.queue_tickets (
      business_id, session_id, service_id, customer_name, ticket_seq, ticket_number, source, estimated_duration_minutes
    ) values (
      v_biz_id, v_session_id, v_service_id, 'Rogue', 999, 'A-999', 'walk_in_desk', 15
    );
    raise exception 'Direct INSERT into queue_tickets must fail';
  exception when sqlstate '42501' then
    null;
  end;

  -- Switch JWT context cleanly to active owner (v_owner_id) for subsequent lifecycle tests
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner_id, 'role', 'authenticated')::text, true);
  select notes into strict v_msg from public.queue_tickets where id = v_ticket.id;
  if v_msg is distinct from 'Waiting at front desk' then
    raise exception 'Deactivated staff UPDATE altered notes unexpectedly: %', v_msg;
  end if;

  -- Ticket already in serving assigned to now-inactive v_staff_member_id completes cleanly without altering staff attribution
  update public.queue_tickets
  set status = 'completed', completed_at = now() + interval '2 seconds'
  where id = v_ticket.id;

  select * into v_ticket from public.queue_tickets where id = v_ticket.id;
  if v_ticket.status <> 'completed' or v_ticket.assigned_staff_id <> v_staff_member_id then
    raise exception 'Serving ticket completion should preserve assigned_staff_id (%)', v_ticket.assigned_staff_id;
  end if;

  -- 7. Terminal-state immutability: authenticated cannot edit completed ticket notes or status (exact 42501)
  begin
    update public.queue_tickets set notes = 'After completion' where id = v_ticket.id;
    raise exception 'Terminal ticket notes edit must fail for authenticated';
  exception when sqlstate '42501' then
    null;
  end;

  -- Test skipped -> called guard against deactivated staff using direct service_role + owner flow
  set local role service_role;
  select * into v_ticket
  from public.issue_queue_ticket(
    v_biz_id, v_service_id, null, 'Walk In Recall', null, null, 'walk_in_desk', null, null
  );
  reset role;
  update public.business_members set is_active = true where id = v_staff_member_id;
  set local role service_role;
  select * into v_ticket from public.advance_queue_ticket(v_biz_id, v_staff_member_id, v_service_id);
  set local role authenticated;
  update public.queue_tickets set status = 'skipped' where id = v_ticket.id;

  reset role;
  update public.business_members set is_active = false where id = v_staff_member_id;
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner_id, 'role', 'authenticated')::text, true);
  set local role authenticated;

  begin
    update public.queue_tickets
    set status = 'called', called_at = now() + interval '3 seconds'
    where id = v_ticket.id;
    raise exception 'Re-calling skipped ticket to deactivated staff must fail';
  exception when sqlstate '22023' then
    null;
  end;

  -- Reassigning to active v_owner_member_id succeeds; also test serving -> cancelled (P3-3)
  update public.queue_tickets
  set status = 'called', assigned_staff_id = v_owner_member_id, called_at = now() + interval '3 seconds'
  where id = v_ticket.id;
  update public.queue_tickets
  set status = 'serving', serving_started_at = now() + interval '4 seconds'
  where id = v_ticket.id;
  update public.queue_tickets
  set status = 'cancelled', cancelled_at = now() + interval '5 seconds'
  where id = v_ticket.id;

  -- Test waiting -> serving direct fast-track and called -> cancelled (P3-3), plus called -> no_show
  set local role service_role;
  select * into v_ticket
  from public.issue_queue_ticket(
    v_biz_id, v_service_id, null, 'Walk In Fast', null, null, 'walk_in_desk', null, null
  );
  set local role authenticated;
  update public.queue_tickets
  set status = 'serving', assigned_staff_id = v_owner_member_id, serving_started_at = now() + interval '6 seconds'
  where id = v_ticket.id;
  update public.queue_tickets
  set status = 'completed', completed_at = now() + interval '7 seconds'
  where id = v_ticket.id;

  set local role service_role;
  select * into v_ticket
  from public.issue_queue_ticket(
    v_biz_id, v_service_id, null, 'Walk In Cancel', null, null, 'walk_in_desk', null, null
  );
  select * into v_ticket from public.advance_queue_ticket(v_biz_id, v_owner_member_id, v_service_id);
  set local role authenticated;
  update public.queue_tickets
  set status = 'cancelled', cancelled_at = now() + interval '8 seconds'
  where id = v_ticket.id;

  -- Test called -> no_show lifecycle via next ticket
  set local role service_role;
  select * into v_ticket
  from public.issue_queue_ticket(
    v_biz_id, v_service_id, null, 'Walk In NoShow', null, null, 'walk_in_desk', null, null
  );
  select * into v_ticket from public.advance_queue_ticket(v_biz_id, v_owner_member_id, v_service_id);

  set local role authenticated;
  update public.queue_tickets set status = 'no_show' where id = v_ticket.id;

  begin
    update public.queue_tickets set status = 'waiting', called_at = null, assigned_staff_id = null where id = v_ticket.id;
    raise exception 'Terminal no_show ticket must fail update with 42501';
  exception when sqlstate '42501' then
    null;
  end;

  -- Test queue_sessions lifecycle + 10. closed maintenance exception
  begin
    update public.queue_sessions set status = 'closed', closed_at = null where id = v_session_id;
    raise exception 'Closing queue session with null closed_at must fail';
  exception when sqlstate '22023' then
    null;
  end;

  update public.queue_sessions set status = 'paused' where id = v_session_id;
  update public.queue_sessions set status = 'open' where id = v_session_id;
  update public.queue_sessions set status = 'closed', closed_at = now() + interval '5 minutes' where id = v_session_id;

  -- Exploit test: authenticated & service_role setting GUC must STILL fail on closed session
  perform set_config('app.allow_queue_seq_maintenance', 'on', true);
  begin
    update public.queue_sessions set last_ticket_seq = 99 where id = v_session_id;
    raise exception 'Authenticated must not use maintenance GUC';
  exception when sqlstate '42501' then
    null;
  end;

  set local role service_role;
  perform set_config('app.allow_queue_seq_maintenance', 'on', true);
  begin
    update public.queue_sessions set last_ticket_seq = 99 where id = v_session_id;
    raise exception 'service_role must not use maintenance GUC';
  exception when sqlstate '42501' then
    null;
  end;

  -- Trusted postgres maintenance: may adjust last_ticket_seq on closed session,
  -- but cannot reopen or alter closed_at
  reset role;
  perform set_config('app.allow_queue_seq_maintenance', 'on', true);
  begin
    update public.queue_sessions set status = 'open', closed_at = null where id = v_session_id;
    raise exception 'Maintenance GUC must not reopen closed session';
  exception when sqlstate '42501' then
    null;
  end;

  update public.queue_sessions set last_ticket_seq = 10 where id = v_session_id;

  raise notice 'ALL_PHASE_1B2_ISOLATED_SQL_TESTS_PASSED';
end $$;

rollback;
