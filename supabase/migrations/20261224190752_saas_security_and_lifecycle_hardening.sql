-- ============================================================================
-- Migration: SaaS Security & Lifecycle Hardening
--
-- Remediates findings from the Dec 24, 2026 SaaS audit:
--   1. Split public vs admin RLS policies on public.subscription_plans so
--      anon never evaluates private.is_platform_admin().
--   2. Atomic RPC public.accept_staff_invite_with_quota() enforcing active
--      team seat limits on acceptance & reactivation under business row lock.
--   3. Least-privilege table/column/view grants on public_businesses,
--      platform_billing_settings (hide updated_by), business_subscriptions
--      (restrict staff & internal admin columns), and referral_conversions
--      (restrict staff & hide cross-tenant referred_owner_id / referred_business_id).
--   4. Prevent start_business_trial() from overwriting active paid plans and
--      make request_subscription_plan_change() atomic & idempotent on open invoices.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Fix Anonymous Subscription Plan Access
-- ----------------------------------------------------------------------------
drop policy if exists subscription_plans_select_authorized on public.subscription_plans;
drop policy if exists subscription_plans_select_public on public.subscription_plans;
drop policy if exists subscription_plans_select_admin on public.subscription_plans;

create policy subscription_plans_select_public
  on public.subscription_plans for select
  to anon, authenticated
  using (is_active = true and is_public = true);

create policy subscription_plans_select_admin
  on public.subscription_plans for select
  to authenticated
  using ((select private.is_platform_admin()));

-- ----------------------------------------------------------------------------
-- 2. Harden View, Settings, Subscription & Referral Permissions
-- ----------------------------------------------------------------------------
-- 2A. public.public_businesses view privileges
revoke all on public.public_businesses from public, anon, authenticated;
grant select on public.public_businesses to anon, authenticated, service_role;
alter view public.public_businesses set (security_invoker = true);

-- 2B. public.platform_billing_settings: hide admin updated_by UUID from anon/authenticated
revoke all on table public.platform_billing_settings from public, anon, authenticated;
grant select (
  id,
  default_trial_days,
  grace_period_days,
  enforce_plan_limits,
  updated_at
) on table public.platform_billing_settings to anon, authenticated;
grant select, insert, update, delete on table public.platform_billing_settings to service_role;

-- 2C. public.business_subscriptions: owner/admin SELECT only, hide internal admin columns
revoke all on table public.business_subscriptions from public, anon, authenticated;
grant select (
  id,
  business_id,
  owner_id,
  plan_id,
  pending_plan_id,
  billing_interval,
  status,
  trial_starts_at,
  trial_ends_at,
  current_period_start,
  current_period_end,
  grace_ends_at,
  cancel_at_period_end,
  cancelled_at,
  expired_at,
  provider,
  created_at,
  updated_at
) on table public.business_subscriptions to authenticated;
grant select, insert, update, delete on table public.business_subscriptions to service_role;

drop policy if exists business_subscriptions_select_authorized on public.business_subscriptions;
create policy business_subscriptions_select_authorized
  on public.business_subscriptions for select
  to authenticated
  using (
    (select private.is_business_owner(business_id))
    or (select private.is_platform_admin())
  );

-- 2D. public.referral_conversions: referrer owner/admin SELECT only, hide cross-tenant IDs
revoke all on table public.referral_conversions from public, anon, authenticated;
grant select (
  id,
  referrer_business_id,
  referral_code,
  status,
  activated_at,
  converted_at,
  created_at,
  updated_at
) on table public.referral_conversions to authenticated;
grant select, insert, update, delete on table public.referral_conversions to service_role;

drop policy if exists referral_conversions_select_authorized on public.referral_conversions;
create policy referral_conversions_select_authorized
  on public.referral_conversions for select
  to authenticated
  using (
    (select private.is_business_owner(referrer_business_id))
    or (select private.is_platform_admin())
  );

-- ----------------------------------------------------------------------------
-- 3. Harden Trial Eligibility (Do Not Overwrite Active Paid Subscriptions)
-- ----------------------------------------------------------------------------
create or replace function public.start_business_trial(
  p_business_id uuid,
  p_owner_id uuid,
  p_plan_slug text default 'professional'
)
returns table (
  started boolean,
  reason text,
  subscription_id uuid,
  trial_ends_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_business public.businesses%rowtype;
  v_plan public.subscription_plans%rowtype;
  v_sub public.business_subscriptions%rowtype;
  v_current_plan public.subscription_plans%rowtype;
  v_trial_days integer;
  v_now timestamptz := now();
  v_trial_end timestamptz;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('owner_trial'),
    pg_catalog.hashtext(p_owner_id::text)
  );

  select * into v_business
  from public.businesses b
  where b.id = p_business_id
  for update;

  if not found then
    raise exception 'Business not found' using errcode = 'P0002';
  end if;

  if v_business.owner_id <> p_owner_id then
    raise exception 'FORBIDDEN: Only the business owner can claim a trial' using errcode = '42501';
  end if;

  if v_business.status in ('suspended', 'archived') then
    return query select false, 'business_ineligible'::text, null::uuid, null::timestamptz;
    return;
  end if;

  if exists (
    select 1 from public.owner_trial_history oth where oth.owner_id = p_owner_id
  ) then
    return query select false, 'owner_trial_already_used'::text, null::uuid, null::timestamptz;
    return;
  end if;

  select * into v_plan
  from public.subscription_plans sp
  where sp.slug = coalesce(nullif(trim(p_plan_slug), ''), 'professional')
    and sp.is_active = true
  limit 1;

  if not found then
    raise exception 'Trial plan not found' using errcode = 'P0002';
  end if;

  select coalesce(pbs.default_trial_days, 14) into v_trial_days
  from public.platform_billing_settings pbs
  where pbs.id = true;

  v_trial_days := greatest(1, least(coalesce(v_trial_days, 14), 90));
  v_trial_end := v_now + make_interval(days => v_trial_days);

  select * into v_sub
  from public.business_subscriptions bs
  where bs.business_id = p_business_id
  for update;

  if found then
    if v_sub.status in ('trialing'::public.subscription_status, 'past_due'::public.subscription_status) then
      return query select false, 'already_in_trial_or_grace'::text, v_sub.id, v_sub.trial_ends_at;
      return;
    end if;

    select * into v_current_plan
    from public.subscription_plans sp
    where sp.id = v_sub.plan_id;

    if v_sub.status = 'active'::public.subscription_status
       and coalesce(v_current_plan.monthly_price_subunits, 0) > 0 then
      return query select false, 'active_paid_subscription'::text, v_sub.id, v_sub.trial_ends_at;
      return;
    end if;

    if v_sub.status = 'cancelled'::public.subscription_status
       and v_sub.cancel_at_period_end = true
       and v_sub.current_period_end is not null
       and v_sub.current_period_end > v_now
       and coalesce(v_current_plan.monthly_price_subunits, 0) > 0 then
      return query select false, 'active_paid_subscription'::text, v_sub.id, v_sub.trial_ends_at;
      return;
    end if;
  end if;

  insert into public.owner_trial_history (
    owner_id, first_trial_business_id, trial_plan_slug, trial_started_at, trial_ends_at
  )
  values (
    p_owner_id, p_business_id, v_plan.slug, v_now, v_trial_end
  );

  insert into public.business_subscriptions (
    business_id, owner_id, plan_id, billing_interval, status,
    trial_starts_at, trial_ends_at, current_period_start, current_period_end,
    cancel_at_period_end, cancelled_at, expired_at
  )
  values (
    p_business_id, p_owner_id, v_plan.id, 'monthly'::public.subscription_billing_interval,
    'trialing'::public.subscription_status, v_now, v_trial_end, v_now, v_trial_end,
    false, null, null
  )
  on conflict (business_id) do update
  set
    plan_id = excluded.plan_id,
    pending_plan_id = null,
    status = 'trialing'::public.subscription_status,
    trial_starts_at = excluded.trial_starts_at,
    trial_ends_at = excluded.trial_ends_at,
    current_period_start = excluded.current_period_start,
    current_period_end = excluded.current_period_end,
    cancel_at_period_end = false,
    cancelled_at = null,
    expired_at = null
  returning * into v_sub;

  insert into public.audit_logs (business_id, actor_id, action, target_type, target_id, metadata)
  values (
    p_business_id,
    p_owner_id,
    'subscription.trial_started',
    'business_subscription',
    v_sub.id::text,
    jsonb_build_object('planSlug', v_plan.slug, 'trialDays', v_trial_days, 'trialEndsAt', v_trial_end)
  );

  return query select true, 'started'::text, v_sub.id, v_sub.trial_ends_at;
end;
$$;

revoke all on function public.start_business_trial(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.start_business_trial(uuid, uuid, text) to service_role;

-- ----------------------------------------------------------------------------
-- 4. Atomic & Idempotent Plan Change RPC (service_role only)
-- ----------------------------------------------------------------------------
create or replace function public.request_subscription_plan_change(
  p_business_id uuid,
  p_actor_id uuid,
  p_plan_slug text,
  p_billing_interval public.subscription_billing_interval,
  p_invoice_number text,
  p_billing_enabled boolean default false
)
returns table (
  outcome text,
  status public.subscription_status,
  invoice_id uuid,
  invoice_number text,
  reused_invoice boolean
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_plan public.subscription_plans%rowtype;
  v_sub public.business_subscriptions%rowtype;
  v_existing_invoice public.subscription_invoices%rowtype;
  v_new_invoice public.subscription_invoices%rowtype;
  v_price_subunits bigint;
  v_next_status public.subscription_status;
  v_now timestamptz := now();
begin
  select * into v_plan
  from public.subscription_plans sp
  where sp.slug = trim(coalesce(p_plan_slug, ''))
    and sp.is_active = true
  limit 1;

  if not found then
    raise exception 'PLAN_NOT_FOUND: Requested subscription plan is unavailable.' using errcode = 'P0002';
  end if;

  select * into v_sub
  from public.business_subscriptions bs
  where bs.business_id = p_business_id
  for update;

  if not found then
    raise exception 'SUBSCRIPTION_NOT_FOUND: Business subscription record missing.' using errcode = 'P0002';
  end if;

  v_price_subunits := case
    when p_billing_interval = 'annual'::public.subscription_billing_interval then v_plan.annual_price_subunits
    else v_plan.monthly_price_subunits
  end;

  if v_price_subunits = 0 then
    if v_sub.status = 'active'::public.subscription_status
       and v_sub.plan_id <> v_plan.id
       and v_sub.current_period_end is not null
       and v_sub.current_period_end > v_now then
      update public.business_subscriptions bs
      set
        pending_plan_id = v_plan.id,
        cancel_at_period_end = true,
        cancelled_at = v_now
      where bs.id = v_sub.id;

      insert into public.audit_logs (business_id, actor_id, action, target_type, target_id, metadata)
      values (
        p_business_id,
        p_actor_id,
        'subscription.downgrade_scheduled',
        'business_subscription',
        v_sub.id::text,
        jsonb_build_object(
          'previousPlanId', v_sub.plan_id,
          'targetPlanSlug', v_plan.slug,
          'effectiveAt', v_sub.current_period_end
        )
      );

      return query select 'downgrade_scheduled'::text, v_sub.status, null::uuid, null::text, false;
      return;
    end if;

    update public.business_subscriptions bs
    set
      plan_id = v_plan.id,
      pending_plan_id = null,
      billing_interval = p_billing_interval,
      status = 'active'::public.subscription_status,
      cancel_at_period_end = false,
      cancelled_at = null,
      expired_at = null
    where bs.id = v_sub.id;

    insert into public.audit_logs (business_id, actor_id, action, target_type, target_id, metadata)
    values (
      p_business_id,
      p_actor_id,
      'subscription.plan_changed_free',
      'business_subscription',
      v_sub.id::text,
      jsonb_build_object(
        'previousPlanId', v_sub.plan_id,
        'newPlanSlug', v_plan.slug
      )
    );

    return query select 'activated_free'::text, 'active'::public.subscription_status, null::uuid, null::text, false;
    return;
  end if;

  v_next_status := case
    when v_sub.status in ('trialing'::public.subscription_status, 'active'::public.subscription_status) then v_sub.status
    else 'incomplete'::public.subscription_status
  end;

  select * into v_existing_invoice
  from public.subscription_invoices si
  where si.business_id = p_business_id
    and si.subscription_id = v_sub.id
    and si.plan_id = v_plan.id
    and si.billing_interval = p_billing_interval
    and si.amount_subunits = v_price_subunits
    and si.status = 'open'::public.subscription_invoice_status
  order by si.issued_at desc
  limit 1
  for update;

  if found then
    update public.business_subscriptions bs
    set
      pending_plan_id = v_plan.id,
      billing_interval = p_billing_interval,
      status = v_next_status
    where bs.id = v_sub.id;

    return query select
      'pending_payment_verification'::text,
      v_next_status,
      v_existing_invoice.id,
      v_existing_invoice.invoice_number,
      true;
    return;
  end if;

  if nullif(trim(coalesce(p_invoice_number, '')), '') is null then
    raise exception 'INVALID_INPUT: Invoice number is required for paid plan requests.' using errcode = '22023';
  end if;

  insert into public.subscription_invoices (
    invoice_number,
    business_id,
    subscription_id,
    plan_id,
    billing_interval,
    amount_subunits,
    currency,
    status,
    metadata
  )
  values (
    trim(p_invoice_number),
    p_business_id,
    v_sub.id,
    v_plan.id,
    p_billing_interval,
    v_price_subunits,
    v_plan.currency,
    'open'::public.subscription_invoice_status,
    jsonb_build_object(
      'requestedBy', p_actor_id,
      'billingEnabled', p_billing_enabled,
      'note', case
        when p_billing_enabled then 'Awaiting Razorpay subscription payment verification'
        else 'Subscription gateway disabled pending Razorpay Partner approval'
      end
    )
  )
  returning * into v_new_invoice;

  update public.business_subscriptions bs
  set
    pending_plan_id = v_plan.id,
    billing_interval = p_billing_interval,
    status = v_next_status
  where bs.id = v_sub.id;

  insert into public.audit_logs (business_id, actor_id, action, target_type, target_id, metadata)
  values (
    p_business_id,
    p_actor_id,
    'subscription.upgrade_requested',
    'business_subscription',
    v_sub.id::text,
    jsonb_build_object(
      'targetPlanSlug', v_plan.slug,
      'billingInterval', p_billing_interval,
      'amountSubunits', v_price_subunits,
      'invoiceId', v_new_invoice.id,
      'invoiceNumber', v_new_invoice.invoice_number,
      'billingEnabled', p_billing_enabled
    )
  );

  return query select
    'pending_payment_verification'::text,
    v_next_status,
    v_new_invoice.id,
    v_new_invoice.invoice_number,
    false;
end;
$$;

revoke all on function public.request_subscription_plan_change(
  uuid, uuid, text, public.subscription_billing_interval, text, boolean
) from public, anon, authenticated;
grant execute on function public.request_subscription_plan_change(
  uuid, uuid, text, public.subscription_billing_interval, text, boolean
) to service_role;

-- ----------------------------------------------------------------------------
-- 5. Transactional Staff Invite Acceptance With Seat Limit Lock (service_role only)
-- ----------------------------------------------------------------------------
create or replace function public.accept_staff_invite_with_quota(
  p_token_hash text,
  p_user_id uuid,
  p_user_email text,
  p_display_name text default null
)
returns table (
  outcome text,
  status_code integer,
  message text,
  business_id uuid,
  business_name text,
  business_owner_id uuid,
  member_id uuid,
  invite_id uuid,
  role public.member_role,
  resolved_display_name text
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_invite public.staff_invites%rowtype;
  v_business public.businesses%rowtype;
  v_existing_member public.business_members%rowtype;
  v_has_member boolean := false;
  v_enforce_limits boolean := false;
  v_sub public.business_subscriptions%rowtype;
  v_starter public.subscription_plans%rowtype;
  v_assigned public.subscription_plans%rowtype;
  v_effective_plan public.subscription_plans%rowtype;
  v_seat_limit integer;
  v_active_members integer := 0;
  v_now timestamptz := now();
  v_profile_name text;
  v_clean_name text;
  v_member_id uuid;
begin
  select * into v_invite
  from public.staff_invites si
  where si.token_hash = p_token_hash
  for update;

  if not found then
    return query select
      'NOT_FOUND'::text, 404, 'Invitation not found or invalid.'::text,
      null::uuid, null::text, null::uuid, null::uuid, null::uuid, null::public.member_role, null::text;
    return;
  end if;

  if lower(trim(v_invite.email)) <> lower(trim(coalesce(p_user_email, ''))) then
    return query select
      'FORBIDDEN'::text, 403, 'This invitation was sent to a different email address.'::text,
      v_invite.business_id, null::text, null::uuid, null::uuid, v_invite.id, v_invite.role, null::text;
    return;
  end if;

  if v_invite.status <> 'pending'::public.invite_status then
    return query select
      'POLICY_VIOLATION'::text, 409,
      format('This invitation has already been %s.', v_invite.status)::text,
      v_invite.business_id, null::text, null::uuid, null::uuid, v_invite.id, v_invite.role, null::text;
    return;
  end if;

  if v_invite.expires_at <= v_now then
    update public.staff_invites si
    set status = 'expired'::public.invite_status
    where si.id = v_invite.id
      and si.status = 'pending'::public.invite_status;

    return query select
      'POLICY_VIOLATION'::text, 410,
      'This invitation has expired. Ask the business owner to send a new one.'::text,
      v_invite.business_id, null::text, null::uuid, null::uuid, v_invite.id, v_invite.role, null::text;
    return;
  end if;

  -- Row-lock business to serialize concurrent invite acceptances & seat quota checks
  select * into v_business
  from public.businesses b
  where b.id = v_invite.business_id
  for update;

  if not found or v_business.status not in (
    'active'::public.business_status,
    'pending_verification'::public.business_status
  ) then
    return query select
      'FORBIDDEN'::text, 403,
      'This business is currently unable to accept new team members.'::text,
      v_invite.business_id, null::text, null::uuid, null::uuid, v_invite.id, v_invite.role, null::text;
    return;
  end if;

  select * into v_existing_member
  from public.business_members bm
  where bm.business_id = v_business.id
    and bm.user_id = p_user_id
  for update;
  v_has_member := found;

  if v_has_member and v_existing_member.is_active then
    return query select
      'SLOT_CONFLICT'::text, 409,
      'You are already an active member of this business workspace.'::text,
      v_business.id, v_business.name, v_business.owner_id, v_existing_member.id, v_invite.id, v_invite.role, null::text;
    return;
  end if;

  select coalesce(pbs.enforce_plan_limits, false) into v_enforce_limits
  from public.platform_billing_settings pbs
  where pbs.id = true;

  if v_enforce_limits then
    select * into v_starter
    from public.subscription_plans sp
    where sp.slug = 'starter'
    limit 1;

    select * into v_sub
    from public.business_subscriptions bs
    where bs.business_id = v_business.id;

    v_effective_plan := v_starter;
    if found then
      select * into v_assigned
      from public.subscription_plans sp
      where sp.id = v_sub.plan_id;

      if found then
        if v_sub.status = 'active'::public.subscription_status then
          v_effective_plan := v_assigned;
        elsif v_sub.status = 'trialing'::public.subscription_status
              and (v_sub.trial_ends_at is null or v_sub.trial_ends_at > v_now) then
          v_effective_plan := v_assigned;
        elsif v_sub.status = 'cancelled'::public.subscription_status
              and v_sub.cancel_at_period_end = true
              and v_sub.current_period_end is not null
              and v_sub.current_period_end > v_now then
          v_effective_plan := v_assigned;
        elsif v_sub.status = 'past_due'::public.subscription_status
              and v_sub.grace_ends_at is not null
              and v_sub.grace_ends_at > v_now then
          v_effective_plan := v_assigned;
        end if;
      end if;
    end if;

    v_seat_limit := nullif(trim(coalesce(v_effective_plan.entitlements ->> 'max_staff_members', '')), '')::integer;

    if v_seat_limit is not null then
      select count(*)::integer into v_active_members
      from public.business_members bm
      where bm.business_id = v_business.id
        and bm.is_active = true;

      if v_active_members >= v_seat_limit then
        return query select
          'POLICY_VIOLATION'::text, 403,
          format(
            'This business has reached the %s team seat limit (%s active). Ask the business owner to upgrade their subscription plan.',
            coalesce(v_effective_plan.name, 'current'),
            v_seat_limit
          )::text,
          v_business.id, v_business.name, v_business.owner_id, null::uuid, v_invite.id, v_invite.role, null::text;
        return;
      end if;
    end if;
  end if;

  select p.full_name into v_profile_name
  from public.profiles p
  where p.id = p_user_id;

  v_clean_name := coalesce(
    nullif(trim(coalesce(p_display_name, '')), ''),
    nullif(trim(coalesce(v_profile_name, '')), ''),
    nullif(split_part(trim(p_user_email), '@', 1), ''),
    'Team Member'
  );

  update public.staff_invites si
  set
    status = 'accepted'::public.invite_status,
    accepted_by = p_user_id,
    accepted_at = v_now
  where si.id = v_invite.id
    and si.status = 'pending'::public.invite_status;

  if not found then
    return query select
      'POLICY_VIOLATION'::text, 409,
      'Invitation could not be claimed because it was modified concurrently.'::text,
      v_business.id, v_business.name, v_business.owner_id, null::uuid, v_invite.id, v_invite.role, null::text;
    return;
  end if;

  if v_has_member then
    update public.business_members bm
    set
      role = v_invite.role,
      display_name = v_clean_name,
      is_active = true
    where bm.id = v_existing_member.id
    returning bm.id into v_member_id;
  else
    insert into public.business_members (
      business_id, user_id, role, display_name, is_active
    )
    values (
      v_business.id, p_user_id, v_invite.role, v_clean_name, true
    )
    returning id into v_member_id;
  end if;

  return query select
    'ACCEPTED'::text,
    200,
    'Invitation accepted.'::text,
    v_business.id,
    v_business.name,
    v_business.owner_id,
    v_member_id,
    v_invite.id,
    v_invite.role,
    v_clean_name;
end;
$$;

revoke all on function public.accept_staff_invite_with_quota(text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.accept_staff_invite_with_quota(text, uuid, text, text) to service_role;
