-- ============================================================================
-- Migration: Atomic Pending Subscription Invoice Cancellation RPC
--
-- Safety guarantees:
--   - Forward-only DDL (adds single RPC and restricts EXECUTE to service_role).
--   - Acquires FOR UPDATE row locks in deadlock-safe order matching
--     request_subscription_plan_change (business_subscriptions -> subscription_invoices).
--   - Verifies business ownership, open/unpaid state, absence of provider invoice,
--     and absence of active/captured payment attempts atomically in one transaction.
--   - Reconciles pending_plan_id & incomplete subscription status and writes
--     an immutable audit log inside the same transaction.
-- ============================================================================

create or replace function public.cancel_pending_subscription_invoice(
  p_business_id uuid,
  p_invoice_id uuid,
  p_actor_id uuid,
  p_reason text default null
)
returns table (
  outcome text,
  status_code integer,
  message text,
  invoice_id uuid,
  invoice_number text,
  status public.subscription_invoice_status
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_business public.businesses%rowtype;
  v_sub public.business_subscriptions%rowtype;
  v_has_sub boolean := false;
  v_invoice public.subscription_invoices%rowtype;
  v_voided public.subscription_invoices%rowtype;
  v_has_active_payment boolean := false;
  v_has_remaining_open boolean := false;
  v_current_plan_price bigint;
  v_next_sub_status public.subscription_status;
  v_reason text;
  v_base_meta jsonb;
  v_now timestamptz := now();
begin
  select b.* into v_business
  from public.businesses b
  where b.id = p_business_id;

  if not found or v_business.owner_id <> p_actor_id then
    return query select
      'forbidden'::text,
      403,
      'FORBIDDEN: Only the business owner can cancel pending subscription requests.'::text,
      null::uuid,
      null::text,
      null::public.subscription_invoice_status;
    return;
  end if;

  -- Lock parent subscription first (same lock order as request_subscription_plan_change)
  -- to prevent ABBA deadlocks under concurrent plan changes and cancellations.
  select bs.* into v_sub
  from public.business_subscriptions bs
  where bs.business_id = p_business_id
  for update;
  v_has_sub := found;

  select si.* into v_invoice
  from public.subscription_invoices si
  where si.id = p_invoice_id
    and si.business_id = p_business_id
  for update;

  if not found then
    return query select
      'not_found'::text,
      404,
      'INVOICE_NOT_FOUND: Subscription invoice not found.'::text,
      null::uuid,
      null::text,
      null::public.subscription_invoice_status;
    return;
  end if;

  if v_invoice.status <> 'open'::public.subscription_invoice_status
     or v_invoice.paid_at is not null then
    return query select
      'ineligible'::text,
      409,
      'INVOICE_INELIGIBLE: Only unpaid open subscription requests can be cancelled.'::text,
      v_invoice.id,
      v_invoice.invoice_number,
      v_invoice.status;
    return;
  end if;

  if nullif(trim(coalesce(v_invoice.provider_invoice_id, '')), '') is not null then
    return query select
      'provider_linked'::text,
      409,
      'INVOICE_INELIGIBLE: This invoice is linked to a gateway invoice and requires support assistance to void.'::text,
      v_invoice.id,
      v_invoice.invoice_number,
      v_invoice.status;
    return;
  end if;

  select exists (
    select 1
    from public.subscription_payment_attempts spa
    where spa.invoice_id = v_invoice.id
      and spa.business_id = p_business_id
      and spa.status in ('initiated', 'pending', 'captured')
  ) into v_has_active_payment;

  if v_has_active_payment then
    return query select
      'active_payment'::text,
      409,
      'INVOICE_HAS_ACTIVE_PAYMENT: A payment attempt is already pending or captured for this invoice. Please contact support.'::text,
      v_invoice.id,
      v_invoice.invoice_number,
      v_invoice.status;
    return;
  end if;

  v_reason := nullif(left(trim(coalesce(p_reason, '')), 300), '');
  v_base_meta := case
    when jsonb_typeof(v_invoice.metadata) = 'object' then v_invoice.metadata
    else '{}'::jsonb
  end;

  update public.subscription_invoices si
  set
    status = 'void'::public.subscription_invoice_status,
    metadata = v_base_meta || jsonb_build_object(
      'cancelledBy', p_actor_id,
      'cancelledAt', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'cancellationReason', coalesce(v_reason, 'Cancelled by business owner')
    )
  where si.id = v_invoice.id
    and si.business_id = p_business_id
    and si.status = 'open'::public.subscription_invoice_status
    and si.paid_at is null
    and nullif(trim(coalesce(si.provider_invoice_id, '')), '') is null
  returning * into v_voided;

  if not found then
    return query select
      'state_changed'::text,
      409,
      'INVOICE_STATE_CHANGED: Invoice status changed before cancellation could complete.'::text,
      v_invoice.id,
      v_invoice.invoice_number,
      v_invoice.status;
    return;
  end if;

  if v_has_sub
     and v_sub.id = v_invoice.subscription_id
     and v_sub.pending_plan_id = v_invoice.plan_id then
    select exists (
      select 1
      from public.subscription_invoices si
      where si.business_id = p_business_id
        and si.subscription_id = v_sub.id
        and si.status = 'open'::public.subscription_invoice_status
    ) into v_has_remaining_open;

    if not v_has_remaining_open then
      v_next_sub_status := v_sub.status;
      if v_sub.status = 'incomplete'::public.subscription_status then
        select sp.monthly_price_subunits into v_current_plan_price
        from public.subscription_plans sp
        where sp.id = v_sub.plan_id
        limit 1;

        if v_current_plan_price is not null and v_current_plan_price = 0 then
          v_next_sub_status := 'active'::public.subscription_status;
        else
          v_next_sub_status := 'expired'::public.subscription_status;
        end if;
      end if;

      update public.business_subscriptions bs
      set
        pending_plan_id = null,
        status = v_next_sub_status
      where bs.id = v_sub.id
        and bs.business_id = p_business_id;
    end if;
  end if;

  insert into public.audit_logs (
    business_id,
    actor_id,
    action,
    target_type,
    target_id,
    metadata
  )
  values (
    p_business_id,
    p_actor_id,
    'subscription.invoice_cancelled',
    'subscription_invoice',
    v_voided.id::text,
    jsonb_build_object(
      'invoiceId', v_voided.id,
      'invoiceNumber', v_voided.invoice_number,
      'previousStatus', v_invoice.status,
      'newStatus', 'void',
      'reason', v_reason
    )
  );

  return query select
    'cancelled'::text,
    200,
    'Pending subscription invoice cancelled.'::text,
    v_voided.id,
    v_voided.invoice_number,
    v_voided.status;
end;
$$;

revoke all on function public.cancel_pending_subscription_invoice(uuid, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.cancel_pending_subscription_invoice(uuid, uuid, uuid, text)
  to service_role;
