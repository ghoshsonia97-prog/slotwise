-- Phase 2L Draft 1: Cryptographic guest checkout cancellation capability (K-03)
-- Forward-only draft migration. Do NOT apply without explicit authorization.
--
-- Purpose:
--   1. Persist ONLY a SHA-256 hash, expiration, and single-use timestamp for
--      guest checkout cancellation capabilities on public.payment_orders.
--   2. Provide server-only (service_role) atomic RPCs to store the hash during
--      guest checkout and atomically verify/consume/release in one transaction.
--   3. Keep guest_cancel_* columns hidden from anon and authenticated via
--      payment_orders' existing column-level SELECT allowlist.

begin;

alter table public.payment_orders
  add column if not exists guest_cancel_token_hash text,
  add column if not exists guest_cancel_token_expires_at timestamptz,
  add column if not exists guest_cancel_token_used_at timestamptz;

alter table public.payment_orders
  drop constraint if exists payment_orders_guest_cancel_hash_hex_chk;

alter table public.payment_orders
  add constraint payment_orders_guest_cancel_hash_hex_chk check (
    guest_cancel_token_hash is null
    or guest_cancel_token_hash ~ '^[a-f0-9]{64}$'
  );

create or replace function public.set_payment_order_cancel_token_hash(
  p_payment_order_id uuid,
  p_business_id uuid,
  p_token_hash text,
  p_expires_at timestamptz
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_clean_hash text;
  v_apt public.appointments%rowtype;
  v_order public.payment_orders%rowtype;
begin
  v_clean_hash := lower(nullif(trim(coalesce(p_token_hash, '')), ''));
  if p_payment_order_id is null
     or p_business_id is null
     or v_clean_hash is null
     or v_clean_hash !~ '^[a-f0-9]{64}$'
     or p_expires_at is null
     or p_expires_at <= now() then
    raise exception 'INVALID_INPUT: Invalid guest cancellation capability parameters'
      using errcode = '22023';
  end if;

  select * into v_order
  from public.payment_orders po
  where po.id = p_payment_order_id
    and po.business_id = p_business_id;

  if not found then
    return false;
  end if;

  -- Canonical lock order: appointments -> payment_orders
  select * into v_apt
  from public.appointments a
  where a.id = v_order.appointment_id
  for update;

  select * into v_order
  from public.payment_orders po
  where po.id = p_payment_order_id
    and po.business_id = p_business_id
  for update;

  if v_apt.customer_id is not null
     or v_apt.status <> 'pending_payment'::public.appointment_status
     or v_order.status not in ('creating_order'::public.payment_order_status, 'created'::public.payment_order_status)
     or v_order.guest_cancel_token_used_at is not null then
    return false;
  end if;

  update public.payment_orders po
  set
    guest_cancel_token_hash = v_clean_hash,
    guest_cancel_token_expires_at = p_expires_at
  where po.id = v_order.id;

  return true;
end;
$$;

create or replace function public.consume_guest_cancel_and_release(
  p_appointment_id uuid,
  p_provider_order_id text,
  p_token_hash text,
  p_reason text default 'Payment checkout cancelled'
)
returns table(
  authorized boolean,
  released boolean,
  reason text
)
language plpgsql
set search_path = ''
as $$
declare
  v_clean_order_id text;
  v_clean_hash text;
  v_clean_reason text;
  v_apt public.appointments%rowtype;
  v_order public.payment_orders%rowtype;
begin
  v_clean_order_id := nullif(trim(coalesce(p_provider_order_id, '')), '');
  v_clean_hash := lower(nullif(trim(coalesce(p_token_hash, '')), ''));
  v_clean_reason := left(coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Payment checkout cancelled'), 300);

  if p_appointment_id is null
     or v_clean_order_id is null
     or v_clean_hash is null
     or v_clean_hash !~ '^[a-f0-9]{64}$' then
    return query select false, false, 'unauthorized'::text;
    return;
  end if;

  -- Canonical lock order: appointments -> payment_orders
  select * into v_apt
  from public.appointments a
  where a.id = p_appointment_id
  for update;

  if not found then
    return query select false, false, 'unauthorized'::text;
    return;
  end if;

  select * into v_order
  from public.payment_orders po
  where po.appointment_id = v_apt.id
  for update;

  if not found
     or v_apt.customer_id is not null
     or v_order.provider_order_id is null
     or v_order.provider_order_id <> v_clean_order_id
     or v_order.guest_cancel_token_hash is null
     or v_order.guest_cancel_token_used_at is not null
     or v_order.guest_cancel_token_expires_at is null
     or v_order.guest_cancel_token_expires_at <= now()
     or v_order.guest_cancel_token_hash <> v_clean_hash then
    return query select false, false, 'unauthorized'::text;
    return;
  end if;

  update public.payment_orders po
  set guest_cancel_token_used_at = now()
  where po.id = v_order.id;

  if v_apt.status <> 'pending_payment'::public.appointment_status
     or v_order.status = 'captured'::public.payment_order_status then
    return query select true, false, 'not_releasable'::text;
    return;
  end if;

  update public.appointments a
  set
    status = 'cancelled'::public.appointment_status,
    cancellation_reason = v_clean_reason,
    cancelled_at = now()
  where a.id = v_apt.id;

  if v_order.status in ('creating_order'::public.payment_order_status, 'created'::public.payment_order_status) then
    update public.payment_orders po
    set
      status = 'cancelled'::public.payment_order_status,
      failure_reason = v_clean_reason
    where po.id = v_order.id;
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
    v_apt.business_id,
    null,
    'payment.guest_hold_cancelled',
    'appointment',
    v_apt.id::text,
    jsonb_build_object(
      'paymentOrderId', v_order.id,
      'providerOrderId', v_clean_order_id,
      'reason', v_clean_reason
    )
  );

  return query select true, true, 'released'::text;
end;
$$;

revoke all on function public.set_payment_order_cancel_token_hash(uuid, uuid, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.set_payment_order_cancel_token_hash(uuid, uuid, text, timestamptz)
  to service_role;

revoke all on function public.consume_guest_cancel_and_release(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.consume_guest_cancel_and_release(uuid, text, text, text)
  to service_role;

commit;
