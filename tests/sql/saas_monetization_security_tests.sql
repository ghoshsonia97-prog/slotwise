-- ============================================================================
-- Slotwise SaaS Monetization Security & Lifecycle SQL Regression Tests
--
-- Strictly for local/disposable PostgreSQL 17 verification.
-- Requires:
--   SET app.allow_disposable_test_run = 'on';
-- Executes inside BEGIN ... ROLLBACK leaving zero residual data.
-- ============================================================================

DO $$
BEGIN
  IF pg_catalog.current_setting('app.allow_disposable_test_run', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'SAFETY_ABORT: app.allow_disposable_test_run=on is required.';
  END IF;
END $$;

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. Verify privilege & view hardening metadata
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_priv_count integer;
  v_has_sec_invoker boolean;
BEGIN
  -- public_businesses must ONLY grant SELECT to anon and authenticated
  SELECT count(*) INTO v_priv_count
  FROM information_schema.role_table_grants
  WHERE table_schema = 'public'
    AND table_name = 'public_businesses'
    AND grantee IN ('PUBLIC', 'anon', 'authenticated')
    AND privilege_type <> 'SELECT';
  IF v_priv_count <> 0 THEN
    RAISE EXCEPTION 'public_businesses still has non-SELECT grants for anon/authenticated/PUBLIC (count=%)', v_priv_count;
  END IF;

  SELECT 'security_invoker=true' = ANY(c.reloptions) INTO v_has_sec_invoker
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'public_businesses';
  IF NOT COALESCE(v_has_sec_invoker, false) THEN
    RAISE EXCEPTION 'public_businesses must preserve security_invoker=true';
  END IF;

  -- platform_billing_settings must NOT grant updated_by to anon or authenticated
  IF pg_catalog.has_column_privilege('anon', 'public.platform_billing_settings', 'updated_by', 'SELECT')
     OR pg_catalog.has_column_privilege('authenticated', 'public.platform_billing_settings', 'updated_by', 'SELECT') THEN
    RAISE EXCEPTION 'platform_billing_settings.updated_by must not be selectable by anon/authenticated';
  END IF;

  -- business_subscriptions must NOT grant internal admin columns to authenticated/anon
  IF pg_catalog.has_column_privilege('authenticated', 'public.business_subscriptions', 'admin_notes', 'SELECT')
     OR pg_catalog.has_column_privilege('authenticated', 'public.business_subscriptions', 'last_override_by', 'SELECT')
     OR pg_catalog.has_column_privilege('authenticated', 'public.business_subscriptions', 'provider_subscription_id', 'SELECT') THEN
    RAISE EXCEPTION 'business_subscriptions internal columns must not be selectable by authenticated';
  END IF;

  -- referral_conversions must NOT grant referred_owner_id or referred_business_id to authenticated/anon
  IF pg_catalog.has_column_privilege('authenticated', 'public.referral_conversions', 'referred_owner_id', 'SELECT')
     OR pg_catalog.has_column_privilege('authenticated', 'public.referral_conversions', 'referred_business_id', 'SELECT') THEN
    RAISE EXCEPTION 'referral_conversions cross-tenant columns must not be selectable by authenticated';
  END IF;

  -- New RPCs must NOT be executable by anon, authenticated, or PUBLIC
  IF pg_catalog.has_function_privilege('anon', 'public.accept_staff_invite_with_quota(text, uuid, text, text)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'public.accept_staff_invite_with_quota(text, uuid, text, text)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', 'public.request_subscription_plan_change(uuid, uuid, text, public.subscription_billing_interval, text, boolean)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'public.request_subscription_plan_change(uuid, uuid, text, public.subscription_billing_interval, text, boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'SaaS RPCs must not be executable by anon/authenticated';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Seed fixture & verify lifecycle, trials, plan-change atomicity & seat quotas
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_owner_a uuid := 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1';
  v_owner_b uuid := 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbb2';
  v_admin_u uuid := 'dddddddd-4444-4444-8444-ddddddddddd4';
  v_staff_1 uuid := 'cccccccc-1111-4111-8111-ccccccccccc1';
  v_staff_2 uuid := 'cccccccc-2222-4222-8222-ccccccccccc2';
  v_staff_3 uuid := 'cccccccc-3333-4333-8333-ccccccccccc3';
  v_staff_4 uuid := 'cccccccc-4444-4444-8444-ccccccccccc4';
  v_biz_a1 uuid  := '11111111-aaaa-4111-8111-111111111111';
  v_biz_a2 uuid  := '22222222-aaaa-4222-8222-222222222222';
  v_biz_b1 uuid  := '33333333-bbbb-4333-8333-333333333333';
  v_cat_id uuid;
  v_pro_id uuid;
  v_custom_id uuid;
  v_sub_a1 uuid;
  v_started boolean;
  v_reason text;
  v_outcome text;
  v_status_code integer;
  v_inv1 uuid;
  v_inv2 uuid;
  v_reused boolean;
  v_open_inv_cnt integer;
  v_pending_plan uuid;
  v_active_cnt integer;
BEGIN
  SELECT id INTO v_cat_id FROM public.categories LIMIT 1;
  SELECT id INTO v_pro_id FROM public.subscription_plans WHERE slug = 'professional';
  SELECT id INTO v_custom_id FROM public.subscription_plans WHERE slug = 'custom';

  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ownera@slotwise.test', 'x', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Owner A"}'::jsonb, now(), now()),
    (v_owner_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ownerb@slotwise.test', 'x', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Owner B"}'::jsonb, now(), now()),
    (v_admin_u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin@slotwise.test', 'x', now(), '{"provider":"email","providers":["email"],"platform_role":"admin"}'::jsonb, '{"full_name":"Platform Admin"}'::jsonb, now(), now()),
    (v_staff_1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'staff1@slotwise.test', 'x', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Staff One"}'::jsonb, now(), now()),
    (v_staff_2, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'staff2@slotwise.test', 'x', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Staff Two"}'::jsonb, now(), now()),
    (v_staff_3, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'staff3@slotwise.test', 'x', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Staff Three"}'::jsonb, now(), now()),
    (v_staff_4, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'staff4@slotwise.test', 'x', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Staff Four"}'::jsonb, now(), now());

  -- Seed an inactive & private plan to verify visibility rules
  INSERT INTO public.subscription_plans (slug, name, description, monthly_price_subunits, annual_price_subunits, is_public, is_active, sort_order)
  VALUES
    ('hidden_beta', 'Hidden Beta', 'Private internal tier', 29900, 299000, false, true, 98),
    ('retired_tier', 'Retired Tier', 'Inactive plan', 19900, 199000, true, false, 99);

  INSERT INTO public.businesses (id, owner_id, category_id, name, slug, timezone, status, is_published)
  VALUES
    (v_biz_a1, v_owner_a, v_cat_id, 'Alpha One', 'alpha-one-hardened', 'Asia/Kolkata', 'active', true),
    (v_biz_a2, v_owner_a, v_cat_id, 'Alpha Two', 'alpha-two-hardened', 'Asia/Kolkata', 'active', false),
    (v_biz_b1, v_owner_b, v_cat_id, 'Beta One', 'beta-one-hardened', 'Asia/Kolkata', 'active', true);

  -- Populate referral conversion & internal subscription notes for tenant isolation checks
  INSERT INTO public.business_referrals (business_id, referral_code, created_by)
  VALUES (v_biz_a1, 'ALPHAREF1', v_owner_a), (v_biz_b1, 'BETAREF1', v_owner_b);

  INSERT INTO public.referral_conversions (referrer_business_id, referred_business_id, referred_owner_id, referral_code, status)
  VALUES (v_biz_a1, v_biz_b1, v_owner_b, 'ALPHAREF1', 'activated');

  UPDATE public.business_subscriptions
  SET admin_notes = 'CONFIDENTIAL_ADMIN_NOTE',
      last_override_by = v_admin_u,
      provider_subscription_id = 'sub_secret_123'
  WHERE business_id IN (v_biz_a1, v_biz_b1);

  -- Test 4A: Active paid plan cannot be overwritten by start_business_trial
  SELECT id INTO v_sub_a1 FROM public.business_subscriptions WHERE business_id = v_biz_b1;
  UPDATE public.business_subscriptions
  SET plan_id = v_pro_id, status = 'active', current_period_start = now(), current_period_end = now() + interval '30 days'
  WHERE id = v_sub_a1;

  SELECT started, reason INTO v_started, v_reason FROM public.start_business_trial(v_biz_b1, v_owner_b, 'professional');
  IF v_started OR v_reason <> 'active_paid_subscription' THEN
    RAISE EXCEPTION 'Active paid subscription should reject start_business_trial, got started=%, reason=%', v_started, v_reason;
  END IF;

  -- Test 4A continued: Starter business starts trial cleanly, second business of same owner rejected
  SELECT started, reason INTO v_started, v_reason FROM public.start_business_trial(v_biz_a1, v_owner_a, 'professional');
  IF NOT v_started OR v_reason <> 'started' THEN
    RAISE EXCEPTION 'Starter business trial failed: started=%, reason=%', v_started, v_reason;
  END IF;
  SELECT started, reason INTO v_started, v_reason FROM public.start_business_trial(v_biz_a2, v_owner_a, 'professional');
  IF v_started OR v_reason <> 'owner_trial_already_used' THEN
    RAISE EXCEPTION 'Second business of same owner should be denied trial, got started=%, reason=%', v_started, v_reason;
  END IF;

  -- Test 4B: request_subscription_plan_change reuses open invoice & preserves atomicity on failure
  SELECT outcome, invoice_id, reused_invoice
  INTO v_outcome, v_inv1, v_reused
  FROM public.request_subscription_plan_change(v_biz_a2, v_owner_a, 'professional', 'monthly', 'SW-REGRESS-001', false);
  IF v_outcome <> 'pending_payment_verification' OR v_inv1 IS NULL OR v_reused THEN
    RAISE EXCEPTION 'First paid plan request failed: outcome=%, reused=%', v_outcome, v_reused;
  END IF;

  SELECT outcome, invoice_id, reused_invoice
  INTO v_outcome, v_inv2, v_reused
  FROM public.request_subscription_plan_change(v_biz_a2, v_owner_a, 'professional', 'monthly', 'SW-REGRESS-002', false);
  IF v_inv2 <> v_inv1 OR NOT v_reused THEN
    RAISE EXCEPTION 'Repeated paid plan request must reuse open invoice: inv1=%, inv2=%, reused=%', v_inv1, v_inv2, v_reused;
  END IF;

  SELECT count(*) INTO v_open_inv_cnt FROM public.subscription_invoices WHERE business_id = v_biz_a2 AND status = 'open';
  IF v_open_inv_cnt <> 1 THEN
    RAISE EXCEPTION 'Expected exactly 1 open invoice, found %', v_open_inv_cnt;
  END IF;

  -- Simulate invoice insert failure (empty invoice number) after switching target plan to business_plus
  BEGIN
    PERFORM * FROM public.request_subscription_plan_change(v_biz_a2, v_owner_a, 'business_plus', 'monthly', '', false);
    RAISE EXCEPTION 'Invalid empty invoice number should fail atomically';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  SELECT pending_plan_id INTO v_pending_plan FROM public.business_subscriptions WHERE business_id = v_biz_a2;
  IF v_pending_plan <> v_pro_id THEN
    RAISE EXCEPTION 'Failed plan change must NOT overwrite pending_plan_id (got %)', v_pending_plan;
  END IF;

  -- Test 2: Enforce staff seat limits during invite acceptance (enforce_plan_limits = true)
  UPDATE public.platform_billing_settings SET enforce_plan_limits = true WHERE id = true;

  INSERT INTO public.staff_invites (business_id, invited_by, email, role, token_hash, status, expires_at)
  VALUES
    (v_biz_a1, v_owner_a, 'staff1@slotwise.test', 'staff', 'hash_staff_1', 'pending', now() + interval '7 days'),
    (v_biz_a1, v_owner_a, 'staff2@slotwise.test', 'staff', 'hash_staff_2', 'pending', now() + interval '7 days'),
    (v_biz_a1, v_owner_a, 'staff3@slotwise.test', 'staff', 'hash_staff_3', 'pending', now() + interval '7 days'),
    (v_biz_a2, v_owner_a, 'staff4@slotwise.test', 'staff', 'hash_starter_over', 'pending', now() + interval '7 days');

  -- v_biz_a2 is on Starter (max_staff_members = 1 -> owner already holds 1 seat); acceptance MUST fail!
  SELECT outcome, status_code INTO v_outcome, v_status_code
  FROM public.accept_staff_invite_with_quota('hash_starter_over', v_staff_4, 'staff4@slotwise.test', 'Staff Four');
  IF v_outcome <> 'POLICY_VIOLATION' OR v_status_code <> 403 THEN
    RAISE EXCEPTION 'Starter limit=1 should block additional staff acceptance: outcome=%, code=%', v_outcome, v_status_code;
  END IF;

  -- v_biz_a1 is trialing Professional (max_staff_members = 3 -> owner=1, so staff1 & staff2 succeed, staff3 blocked!)
  SELECT outcome INTO v_outcome FROM public.accept_staff_invite_with_quota('hash_staff_1', v_staff_1, 'staff1@slotwise.test', 'Staff One');
  IF v_outcome <> 'ACCEPTED' THEN RAISE EXCEPTION 'Staff 1 below limit failed: %', v_outcome; END IF;

  SELECT outcome INTO v_outcome FROM public.accept_staff_invite_with_quota('hash_staff_2', v_staff_2, 'staff2@slotwise.test', 'Staff Two');
  IF v_outcome <> 'ACCEPTED' THEN RAISE EXCEPTION 'Staff 2 up to limit (3/3) failed: %', v_outcome; END IF;

  SELECT outcome, status_code INTO v_outcome, v_status_code
  FROM public.accept_staff_invite_with_quota('hash_staff_3', v_staff_3, 'staff3@slotwise.test', 'Staff Three');
  IF v_outcome <> 'POLICY_VIOLATION' OR v_status_code <> 403 THEN
    RAISE EXCEPTION 'Staff 3 at seat limit (3/3) must be rejected: outcome=%, code=%', v_outcome, v_status_code;
  END IF;

  -- Ensure rejected invite stays pending so upgrade can unlock it cleanly
  IF NOT EXISTS (SELECT 1 FROM public.staff_invites WHERE token_hash = 'hash_staff_3' AND status = 'pending') THEN
    RAISE EXCEPTION 'Rejected invite should remain pending';
  END IF;

  -- Deactivate Staff 2 -> reactivate via invite should be blocked when 3/3 full, allowed at 2/3
  UPDATE public.business_members SET is_active = false WHERE business_id = v_biz_a1 AND user_id = v_staff_2;
  INSERT INTO public.staff_invites (business_id, invited_by, email, role, token_hash, status, expires_at)
  VALUES (v_biz_a1, v_owner_a, 'staff2@slotwise.test', 'staff', 'hash_staff_2_reactivate', 'pending', now() + interval '7 days');

  -- Accept staff 3 first -> reaches 3/3 active
  SELECT outcome INTO v_outcome FROM public.accept_staff_invite_with_quota('hash_staff_3', v_staff_3, 'staff3@slotwise.test', 'Staff Three');
  IF v_outcome <> 'ACCEPTED' THEN RAISE EXCEPTION 'Staff 3 after slot freed failed: %', v_outcome; END IF;

  -- Reactivating staff 2 at 3/3 MUST fail
  SELECT outcome, status_code INTO v_outcome, v_status_code
  FROM public.accept_staff_invite_with_quota('hash_staff_2_reactivate', v_staff_2, 'staff2@slotwise.test', 'Staff Two');
  IF v_outcome <> 'POLICY_VIOLATION' OR v_status_code <> 403 THEN
    RAISE EXCEPTION 'Reactivation at seat limit must fail: outcome=%, code=%', v_outcome, v_status_code;
  END IF;

  -- Upgrade v_biz_a1 to Custom (unlimited: max_staff_members = null) -> reactivation MUST succeed!
  UPDATE public.business_subscriptions SET plan_id = v_custom_id, status = 'active' WHERE business_id = v_biz_a1;
  SELECT outcome INTO v_outcome
  FROM public.accept_staff_invite_with_quota('hash_staff_2_reactivate', v_staff_2, 'staff2@slotwise.test', 'Staff Two');
  IF v_outcome <> 'ACCEPTED' THEN
    RAISE EXCEPTION 'Unlimited Custom plan reactivation failed: %', v_outcome;
  END IF;

  SELECT count(*)::integer INTO v_active_cnt FROM public.business_members WHERE business_id = v_biz_a1 AND is_active = true;
  IF v_active_cnt <> 4 THEN
    RAISE EXCEPTION 'Expected 4 active members on Custom plan, got %', v_active_cnt;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Role-Based Security Tests (anon, owner, staff, cross-tenant, admin)
-- ----------------------------------------------------------------------------
-- 2A. Anonymous visitor
SET LOCAL ROLE anon;
DO $$
DECLARE v_cnt integer;
BEGIN
  -- Can read active public plans (4 seeded plans), must NOT see inactive or private plans
  SELECT count(*) INTO v_cnt FROM public.subscription_plans;
  IF v_cnt <> 4 THEN
    RAISE EXCEPTION 'Anon expected exactly 4 public active plans, saw %', v_cnt;
  END IF;

  -- Can read non-secret platform billing config without updated_by
  SELECT count(*) INTO v_cnt FROM public.platform_billing_settings;
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'Anon expected 1 platform_billing_settings row, saw %', v_cnt;
  END IF;

  BEGIN
    PERFORM updated_by FROM public.platform_billing_settings;
    RAISE EXCEPTION 'Anon MUST NOT read platform_billing_settings.updated_by';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- public_businesses read works (unpublished alpha-two must be excluded), write fails
  SELECT count(*) INTO v_cnt FROM public.public_businesses;
  IF v_cnt <> 2 THEN
    RAISE EXCEPTION 'Anon expected 2 published active public_businesses, saw %', v_cnt;
  END IF;

  BEGIN
    DELETE FROM public.public_businesses;
    RAISE EXCEPTION 'Anon MUST NOT delete public_businesses';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- Anon cannot access private SaaS tables
  BEGIN
    PERFORM count(*) FROM public.business_subscriptions;
    RAISE EXCEPTION 'Anon MUST NOT read business_subscriptions';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

-- 2B. Ordinary Authenticated Owner A
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1","role":"authenticated"}', true);
DO $$
DECLARE v_cnt integer;
BEGIN
  -- Ordinary user only sees 4 public active plans (not hidden_beta or retired_tier)
  SELECT count(*) INTO v_cnt FROM public.subscription_plans;
  IF v_cnt <> 4 THEN
    RAISE EXCEPTION 'Ordinary authenticated user expected 4 plans, saw %', v_cnt;
  END IF;

  -- Owner A can read safe columns of own 2 business_subscriptions (not Owner B's)
  SELECT count(*) INTO v_cnt FROM public.business_subscriptions;
  IF v_cnt <> 2 THEN
    RAISE EXCEPTION 'Owner A expected 2 own subscriptions, saw %', v_cnt;
  END IF;

  -- Owner cannot read internal admin_notes / last_override_by / provider_subscription_id
  BEGIN
    PERFORM admin_notes FROM public.business_subscriptions;
    RAISE EXCEPTION 'Authenticated owner MUST NOT read internal admin_notes';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- Owner A sees only safe referral_conversions columns
  SELECT count(*) INTO v_cnt FROM public.referral_conversions;
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'Owner A expected 1 referral conversion summary row, saw %', v_cnt;
  END IF;

  BEGIN
    PERFORM referred_owner_id FROM public.referral_conversions;
    RAISE EXCEPTION 'Authenticated owner MUST NOT read referred_owner_id';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

-- 2C. Ordinary Authenticated Staff Member of Business A1
SELECT set_config('request.jwt.claims', '{"sub":"cccccccc-1111-4111-8111-ccccccccccc1","role":"authenticated"}', true);
DO $$
DECLARE v_cnt integer;
BEGIN
  SELECT count(*) INTO v_cnt FROM public.business_subscriptions;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'Ordinary staff expected 0 business_subscriptions rows via RLS, saw %', v_cnt;
  END IF;

  SELECT count(*) INTO v_cnt FROM public.referral_conversions;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'Ordinary staff expected 0 referral_conversions rows via RLS, saw %', v_cnt;
  END IF;
END $$;

-- 2D. Cross-tenant Owner B cannot read Owner A subscription or referral conversions
SELECT set_config('request.jwt.claims', '{"sub":"bbbbbbbb-2222-4222-8222-bbbbbbbbbbb2","role":"authenticated"}', true);
DO $$
DECLARE
  v_cnt integer;
  v_own_sub_cnt integer;
BEGIN
  SELECT count(*) INTO v_own_sub_cnt FROM public.business_subscriptions WHERE business_id = '11111111-aaaa-4111-8111-111111111111';
  IF v_own_sub_cnt <> 0 THEN
    RAISE EXCEPTION 'Cross-tenant Owner B read Owner A subscription';
  END IF;

  -- Referred business owner B must NOT read referrer A's referral_conversions row
  SELECT count(*) INTO v_cnt FROM public.referral_conversions;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'Referred business owner B should see 0 referrer conversion rows, saw %', v_cnt;
  END IF;
END $$;

-- 2E. Authenticated Platform Admin can see inactive/private plans and all subscriptions
SELECT set_config('request.jwt.claims', '{"sub":"dddddddd-4444-4444-8444-ddddddddddd4","role":"authenticated","app_metadata":{"platform_role":"admin"}}', true);
DO $$
DECLARE v_cnt integer;
BEGIN
  SELECT count(*) INTO v_cnt FROM public.subscription_plans;
  IF v_cnt <> 6 THEN
    RAISE EXCEPTION 'Platform admin expected 6 plans (including inactive/private), saw %', v_cnt;
  END IF;

  SELECT count(*) INTO v_cnt FROM public.business_subscriptions;
  IF v_cnt <> 3 THEN
    RAISE EXCEPTION 'Platform admin expected all 3 business_subscriptions rows, saw %', v_cnt;
  END IF;
END $$;

RESET ROLE;
SELECT 'SAAS_MONETIZATION_SQL_REGRESSION_TESTS_PASSED' AS verdict;
ROLLBACK;