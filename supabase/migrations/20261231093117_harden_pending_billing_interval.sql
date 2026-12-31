-- ============================================================================
-- Migration: Preserve Active Billing Interval During Pending Upgrade Requests
--
-- Safety guarantees:
--   - Forward-only DDL (replaces request_subscription_plan_change in place).
--   - Preserves exact 6-parameter signature and service_role-only EXECUTE ACL.
--   - Paid upgrade requests store the requested interval on subscription_invoices
--     and do NOT overwrite business_subscriptions.billing_interval until an
--     authorized admin activation or verified payment completes.
-- ============================================================================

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
    -- Keep active billing_interval untouched until payment or authorized activation settles
    update public.business_subscriptions bs
    set
      pending_plan_id = v_plan.id,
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

  -- Keep active billing_interval untouched until payment or authorized activation settles
  update public.business_subscriptions bs
  set
    pending_plan_id = v_plan.id,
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
