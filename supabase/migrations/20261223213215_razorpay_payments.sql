-- ============================================================================
-- SLOTWISE MIGRATION 12B (REVISED DRAFT v5): RAZORPAY DIRECT MERCHANT PAYMENTS
-- STATUS: DESIGN DRAFT ONLY — DO NOT APPLY OR MOVE TO supabase/migrations/ YET
-- PREREQUISITE: Migration 12A (v6) must already be committed.
--
-- Supersedes v4 (preserved intact in supabase/drafts/) with:
--   1. Migration 16 ACL parity on private trigger functions.
--   2. Partial & multi-attempt refund support up to captured_amount_subunits.
--   3. reschedule_appointment() expired pending_payment hold cleanup.
--
-- Canonical Lock Ordering Invariant across ALL payment, hold, cancellation & refund paths:
--   1. public.appointments (FOR UPDATE / FOR UPDATE SKIP LOCKED, ordered by id)
--   2. public.payment_orders (FOR UPDATE, ordered by id)
--   3. public.payment_refund_attempts (FOR UPDATE, ordered by id)
-- Never acquire locks in reverse order.
--
-- Standardized Hold Expiry Boundary:
--   - Active hold:  payment_expires_at > now()
--   - Expired hold: payment_expires_at <= now()
--
-- Supported Currency Note:
--   Slotwise currently scales service prices via (price * 100)::bigint, which
--   assumes 2-decimal currencies ('INR' default for Indian businesses, 'USD'
--   preserved for existing services). Do not enable 0-decimal (e.g. JPY) or
--   3-decimal currencies without first adding a currency-exponent mapping.
--
-- Note on payment_order_status = 'failed':
--   Retained in the enum for optional future payment.failed telemetry/audit
--   recording; intentionally has no standalone RPC in Migration 12B so a failed
--   customer attempt inside an active hold still allows retrying Checkout until
--   payment_expires_at <= now(). Any future handler must never overwrite
--   'captured', 'amount_mismatch', or 'late_payment_refund_required'.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Currency defaults for new Indian services & appointments
-- Existing USD/other prices and historical appointment snapshots stay intact.
-- ----------------------------------------------------------------------------
alter table public.services
  alter column currency set default 'INR';

alter table public.appointments
  alter column currency_snapshot set default 'INR';

-- ----------------------------------------------------------------------------
-- 2. Appointments payment-hold fields, nullable pre-payment pass token,
--    constraints, and strict INSERT/UPDATE protection trigger
-- ----------------------------------------------------------------------------
alter table public.appointments
  add column if not exists payment_required boolean not null default false,
  add column if not exists payment_expires_at timestamptz;

-- Allow checkin_token to remain NULL while unpaid (status = 'pending_payment'
-- or expired/aborted unpaid holds).
-- Free bookings via public.book_appointment() generate checkin_token explicitly;
-- paid bookings generate checkin_token strictly inside confirm_paid_appointment().
alter table public.appointments
  alter column checkin_token drop not null,
  alter column checkin_token drop default;

update public.appointments
set checkin_token = encode(extensions.gen_random_bytes(24), 'hex')
where checkin_token is null
  and status <> 'pending_payment'
  and payment_required = false;

-- Verified absent across Migrations 01-11: composite unique key for tenant FKs
alter table public.appointments
  drop constraint if exists appointments_business_id_id_key;

alter table public.appointments
  add constraint appointments_business_id_id_key unique (business_id, id);

alter table public.appointments
  drop constraint if exists appointments_checkin_token_requires_paid_state;

alter table public.appointments
  add constraint appointments_checkin_token_requires_paid_state check (
    (status = 'pending_payment' and checkin_token is null)
    or (status <> 'pending_payment' and (status = 'cancelled' or checkin_token is not null))
  );

alter table public.appointments
  drop constraint if exists appointments_no_staff_overlap;

alter table public.appointments
  add constraint appointments_no_staff_overlap exclude using gist (
    staff_id with =,
    tstzrange(blocked_start_at, blocked_end_at, '[)') with &&
  )
  where (status in ('pending_payment', 'pending', 'confirmed', 'checked_in', 'in_progress'));

create index if not exists appointments_pending_payment_expiry_idx
  on public.appointments (payment_expires_at, id)
  where status = 'pending_payment';

-- Defense-in-depth: drop legacy member direct-insert policy so both RLS
-- and the BEFORE INSERT trigger block unvalidated direct client inserts.
drop policy if exists appointments_member_insert on public.appointments;

-- Block all non-service direct inserts on public.appointments (forged prices,
-- currency snapshots, check-in tokens, or pre-confirmed statuses) and protect
-- financial/payment/pass fields on update.
create or replace function private.protect_appointment_payment_fields()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user in ('service_role', 'postgres', 'supabase_admin') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    raise exception 'Appointments must be created through validated server booking endpoints'
      using errcode = '42501';
  end if;

  if new.business_id is distinct from old.business_id
     or new.service_id is distinct from old.service_id
     or new.service_name_snapshot is distinct from old.service_name_snapshot
     or new.payment_required is distinct from old.payment_required
     or new.payment_expires_at is distinct from old.payment_expires_at
     or new.checkin_token is distinct from old.checkin_token
     or new.booking_code is distinct from old.booking_code
     or new.price_snapshot is distinct from old.price_snapshot
     or new.currency_snapshot is distinct from old.currency_snapshot then
    raise exception 'Insufficient privileges to modify protected payment, snapshot, or check-in fields'
      using errcode = '42501';
  end if;

  if old.status = 'pending_payment'::public.appointment_status
     and new.status is distinct from old.status then
    raise exception 'Pending-payment appointments can only transition via verified payment or expiry'
      using errcode = '42501';
  end if;

  if new.status = 'pending_payment'::public.appointment_status
     and old.status is distinct from 'pending_payment'::public.appointment_status then
    raise exception 'Cannot move an appointment back to pending_payment'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function private.protect_appointment_payment_fields() from public, anon, authenticated, service_role;

drop trigger if exists appointments_protect_payment_fields on public.appointments;
create trigger appointments_protect_payment_fields
  before insert or update on public.appointments
  for each row execute function private.protect_appointment_payment_fields();

-- ----------------------------------------------------------------------------
-- 3. Connected Merchant Razorpay Accounts (Server-only OAuth credentials)
-- ----------------------------------------------------------------------------
create table if not exists public.business_payment_accounts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null unique references public.businesses(id) on delete cascade,
  provider public.payment_provider not null default 'razorpay',
  connection_status public.payment_connection_status not null default 'disconnected',
  razorpay_account_id text,
  public_token text,
  access_token_encrypted text,
  refresh_token_encrypted text,
  token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scopes text[] not null default '{}',
  supported_currencies text[] not null default array['INR']::text[],
  is_live_mode boolean not null default false,
  connected_by uuid references public.profiles(id) on delete set null,
  connected_at timestamptz,
  revoked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id)
);

create index if not exists business_payment_accounts_rzp_acc_idx
  on public.business_payment_accounts (razorpay_account_id)
  where razorpay_account_id is not null;

drop trigger if exists business_payment_accounts_set_updated_at on public.business_payment_accounts;
create trigger business_payment_accounts_set_updated_at
  before update on public.business_payment_accounts
  for each row execute function private.set_updated_at();

alter table public.business_payment_accounts enable row level security;
revoke all on table public.business_payment_accounts from public, anon, authenticated;
grant select (
  id,
  business_id,
  provider,
  connection_status,
  razorpay_account_id,
  supported_currencies,
  is_live_mode,
  scopes,
  connected_at,
  revoked_at,
  last_error,
  updated_at
) on table public.business_payment_accounts to authenticated;
grant select, insert, update, delete on table public.business_payment_accounts to service_role;

drop policy if exists business_payment_accounts_select_owner_or_admin on public.business_payment_accounts;
create policy business_payment_accounts_select_owner_or_admin
  on public.business_payment_accounts for select
  to authenticated
  using (
    (select private.is_business_owner(business_id))
    or (select private.is_platform_admin())
  );

-- ----------------------------------------------------------------------------
-- 4. Payment Orders (separates expected order amount from actual captured amount)
-- ----------------------------------------------------------------------------
create table if not exists public.payment_orders (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  appointment_id uuid not null unique references public.appointments(id) on delete cascade,
  payment_account_id uuid not null,
  requested_staff_id uuid,
  provider public.payment_provider not null default 'razorpay',
  idempotency_key text not null unique,
  provider_order_id text unique,
  provider_payment_id text unique,
  expected_amount_subunits bigint not null check (expected_amount_subunits between 100 and 500000000),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  captured_amount_subunits bigint check (captured_amount_subunits is null or captured_amount_subunits > 0),
  captured_currency text check (captured_currency is null or captured_currency ~ '^[A-Z]{3}$'),
  status public.payment_order_status not null default 'creating_order',
  refund_status public.payment_refund_status not null default 'none',
  refund_amount_subunits bigint check (
    refund_amount_subunits is null
    or (
      refund_amount_subunits > 0
      and captured_amount_subunits is not null
      and refund_amount_subunits <= captured_amount_subunits
    )
  ),
  provider_captured_at timestamptz,
  late_capture_classification text check (
    late_capture_classification is null
    or late_capture_classification in (
      'captured_before_expiry_reported_late',
      'captured_after_expiry',
      'capture_timing_unknown'
    )
  ),
  verified_via text check (verified_via is null or verified_via in ('checkout_verify', 'webhook')),
  failure_reason text,
  metadata jsonb not null default '{}'::jsonb,
  verified_at timestamptz,
  refunded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id),
  foreign key (business_id, appointment_id)
    references public.appointments(business_id, id)
    on delete cascade,
  foreign key (business_id, payment_account_id)
    references public.business_payment_accounts(business_id, id)
    on delete restrict
);

create index if not exists payment_orders_business_status_idx
  on public.payment_orders (business_id, status, created_at desc);

create index if not exists payment_orders_refund_required_idx
  on public.payment_orders (refund_status)
  where refund_status in ('refund_required', 'refund_requested', 'refund_pending', 'refund_failed');

drop trigger if exists payment_orders_set_updated_at on public.payment_orders;
create trigger payment_orders_set_updated_at
  before update on public.payment_orders
  for each row execute function private.set_updated_at();

alter table public.payment_orders enable row level security;
revoke all on table public.payment_orders from public, anon, authenticated;
grant select (
  id,
  business_id,
  appointment_id,
  provider,
  provider_order_id,
  provider_payment_id,
  expected_amount_subunits,
  currency,
  captured_amount_subunits,
  captured_currency,
  status,
  refund_status,
  refund_amount_subunits,
  provider_captured_at,
  verified_at,
  refunded_at,
  created_at
) on table public.payment_orders to authenticated;
grant select, insert, update, delete on table public.payment_orders to service_role;

drop policy if exists payment_orders_select_authorized on public.payment_orders;
create policy payment_orders_select_authorized
  on public.payment_orders for select
  to authenticated
  using (
    (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
    or exists (
      select 1 from public.appointments a
      where a.id = payment_orders.appointment_id
        and a.customer_id = (select auth.uid())
    )
  );

-- ----------------------------------------------------------------------------
-- 5. Dedicated Refund-Attempt Ledger (full attempt history, retries, provider IDs)
-- ----------------------------------------------------------------------------
create table if not exists public.payment_refund_attempts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  payment_order_id uuid not null references public.payment_orders(id) on delete cascade,
  appointment_id uuid not null,
  attempt_number integer not null check (attempt_number > 0),
  idempotency_key text not null unique,
  provider_payment_id text not null,
  provider_refund_id text unique,
  intended_amount_subunits bigint not null check (intended_amount_subunits > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  provider_refund_amount_subunits bigint check (
    provider_refund_amount_subunits is null
    or provider_refund_amount_subunits > 0
  ),
  provider_status text check (
    provider_status is null
    or provider_status in ('created', 'pending', 'processed', 'failed')
  ),
  status public.payment_refund_status not null default 'refund_requested'
    check (status in ('refund_requested', 'refund_pending', 'refund_processed', 'refund_failed')),
  reason text,
  failure_reason text,
  requested_by uuid references public.profiles(id) on delete set null,
  requested_at timestamptz not null default now(),
  last_provider_event_at timestamptz,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (payment_order_id, attempt_number),
  foreign key (business_id, appointment_id)
    references public.appointments(business_id, id)
    on delete cascade,
  foreign key (business_id, payment_order_id)
    references public.payment_orders(business_id, id)
    on delete cascade
);

-- Allow at most one in-flight (requested/pending) refund attempt per order;
-- completed partial refunds and failed attempts stay preserved cleanly while
-- allowing subsequent partial refunds or retries up to captured_amount_subunits.
create unique index if not exists payment_refund_attempts_one_active_idx
  on public.payment_refund_attempts (payment_order_id)
  where status in ('refund_requested', 'refund_pending');

create index if not exists payment_refund_attempts_business_idx
  on public.payment_refund_attempts (business_id, created_at desc);

drop trigger if exists payment_refund_attempts_set_updated_at on public.payment_refund_attempts;
create trigger payment_refund_attempts_set_updated_at
  before update on public.payment_refund_attempts
  for each row execute function private.set_updated_at();

alter table public.payment_refund_attempts enable row level security;
revoke all on table public.payment_refund_attempts from public, anon, authenticated;
grant select (
  id,
  business_id,
  payment_order_id,
  appointment_id,
  attempt_number,
  provider_refund_id,
  intended_amount_subunits,
  currency,
  provider_refund_amount_subunits,
  provider_status,
  status,
  reason,
  requested_at,
  processed_at,
  created_at
) on table public.payment_refund_attempts to authenticated;
grant select, insert, update, delete on table public.payment_refund_attempts to service_role;

drop policy if exists payment_refund_attempts_select_authorized on public.payment_refund_attempts;
create policy payment_refund_attempts_select_authorized
  on public.payment_refund_attempts for select
  to authenticated
  using (
    (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
    or exists (
      select 1 from public.appointments a
      where a.id = payment_refund_attempts.appointment_id
        and a.customer_id = (select auth.uid())
    )
  );

-- ----------------------------------------------------------------------------
-- 5B. Direct-Cancellation Refund Sync Trigger (SECURITY DEFINER)
-- Ensures direct cancellation of a verified paid appointment (e.g. via owner
-- or staff member RLS UPDATE) preserves the refund obligation without relaxing
-- client write restrictions on public.payment_orders or payment_refund_attempts.
-- Canonical lock order is preserved because the triggering UPDATE already holds
-- the row lock on public.appointments before locking public.payment_orders.
-- ----------------------------------------------------------------------------
create or replace function private.sync_cancelled_paid_appointment_refund()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order_id uuid;
  v_actor_id uuid;
begin
  if new.status = 'cancelled'::public.appointment_status
     and old.status is distinct from 'cancelled'::public.appointment_status
     and new.payment_required = true
     and new.checkin_token is not null then
    update public.payment_orders po
    set
      refund_status = 'refund_required'::public.payment_refund_status,
      refund_amount_subunits = greatest(
        0,
        po.captured_amount_subunits - coalesce((
          select sum(coalesce(pra.provider_refund_amount_subunits, pra.intended_amount_subunits))::bigint
          from public.payment_refund_attempts pra
          where pra.payment_order_id = po.id
            and pra.status = 'refund_processed'
        ), 0)
      )
    where po.appointment_id = new.id
      and po.business_id = new.business_id
      and po.status = 'captured'::public.payment_order_status
      and po.refund_status in ('none'::public.payment_refund_status, 'refund_partially_processed'::public.payment_refund_status)
      and po.captured_amount_subunits is not null
      and not exists (
        select 1
        from public.payment_refund_attempts pra
        where pra.payment_order_id = po.id
          and pra.status in ('refund_requested', 'refund_pending')
      )
    returning po.id into v_order_id;

    if v_order_id is not null then
      v_actor_id := coalesce(new.cancelled_by, auth.uid());

      insert into public.audit_logs (business_id, actor_id, action, target_type, target_id, metadata)
      values (
        new.business_id,
        v_actor_id,
        'payment.cancelled_appointment_refund_required',
        'payment_order',
        v_order_id::text,
        jsonb_build_object(
          'appointmentId', new.id,
          'previousAppointmentStatus', old.status,
          'cancellationReason', new.cancellation_reason
        )
      );
    end if;
  end if;

  return null;
end;
$$;

revoke all on function private.sync_cancelled_paid_appointment_refund() from public, anon, authenticated, service_role;

drop trigger if exists appointments_sync_cancelled_paid_refund on public.appointments;
create trigger appointments_sync_cancelled_paid_refund
  after update of status on public.appointments
  for each row execute function private.sync_cancelled_paid_appointment_refund();

-- ----------------------------------------------------------------------------
-- 6. Webhook Event Deduplication & Retry-Safe Lifecycle (service_role only)
-- ----------------------------------------------------------------------------
create table if not exists public.payment_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider public.payment_provider not null default 'razorpay',
  event_id text not null,
  event_type text not null,
  razorpay_account_id text,
  payload_sha256 text not null,
  processing_status public.webhook_processing_status not null default 'received',
  attempt_count integer not null default 0 check (attempt_count >= 0),
  last_attempted_at timestamptz,
  error_message text,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (provider, event_id)
);

create index if not exists payment_webhook_events_account_idx
  on public.payment_webhook_events (razorpay_account_id, received_at desc)
  where razorpay_account_id is not null;

create index if not exists payment_webhook_events_retry_idx
  on public.payment_webhook_events (processing_status, last_attempted_at)
  where processing_status in ('received', 'processing', 'failed');

alter table public.payment_webhook_events enable row level security;
revoke all on table public.payment_webhook_events from public, anon, authenticated;
grant select, insert, update, delete on table public.payment_webhook_events to service_role;

create or replace function public.begin_payment_webhook_event(
  p_event_id text,
  p_event_type text,
  p_razorpay_account_id text,
  p_payload_sha256 text
)
returns table (
  should_process boolean,
  webhook_event_id uuid,
  current_status public.webhook_processing_status,
  reason text
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_clean_event_id text;
  v_clean_event_type text;
  v_clean_sha text;
  v_row public.payment_webhook_events%rowtype;
begin
  v_clean_event_id := nullif(trim(coalesce(p_event_id, '')), '');
  v_clean_event_type := nullif(trim(coalesce(p_event_type, '')), '');
  v_clean_sha := nullif(trim(coalesce(p_payload_sha256, '')), '');

  if v_clean_event_id is null or v_clean_event_type is null or v_clean_sha is null then
    raise exception 'INVALID_INPUT: Webhook event ID, type, and payload digest are required' using errcode = '22023';
  end if;

  insert into public.payment_webhook_events (
    provider, event_id, event_type, razorpay_account_id, payload_sha256, processing_status, attempt_count
  )
  values (
    'razorpay', v_clean_event_id, v_clean_event_type, nullif(trim(coalesce(p_razorpay_account_id, '')), ''),
    v_clean_sha, 'received', 0
  )
  on conflict (provider, event_id) do nothing;

  select * into v_row
  from public.payment_webhook_events pwe
  where pwe.provider = 'razorpay'
    and pwe.event_id = v_clean_event_id
  for update;

  if v_row.payload_sha256 <> v_clean_sha then
    raise exception 'WEBHOOK_DIGEST_MISMATCH: Event ID % already seen with different payload', v_clean_event_id
      using errcode = '23505';
  end if;

  if v_row.processing_status in ('processed', 'ignored') then
    return query
    select false, v_row.id, v_row.processing_status, 'already_completed'::text;
    return;
  end if;

  if v_row.processing_status = 'processing'
     and v_row.last_attempted_at is not null
     and v_row.last_attempted_at > now() - interval '2 minutes' then
    return query
    select false, v_row.id, v_row.processing_status, 'in_flight'::text;
    return;
  end if;

  update public.payment_webhook_events pwe
  set
    processing_status = 'processing',
    attempt_count = pwe.attempt_count + 1,
    last_attempted_at = now(),
    error_message = null
  where pwe.id = v_row.id
  returning * into v_row;

  return query
  select true, v_row.id, v_row.processing_status, 'claimed'::text;
end;
$$;

revoke all on function public.begin_payment_webhook_event(text, text, text, text) from public, anon, authenticated;
grant execute on function public.begin_payment_webhook_event(text, text, text, text) to service_role;

create or replace function public.complete_payment_webhook_event(
  p_webhook_event_id uuid,
  p_status public.webhook_processing_status,
  p_error_message text default null
)
returns public.payment_webhook_events
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row public.payment_webhook_events%rowtype;
begin
  if p_status not in ('processed', 'ignored', 'failed') then
    raise exception 'INVALID_INPUT: Final webhook status must be processed, ignored, or failed' using errcode = '22023';
  end if;

  select * into v_row
  from public.payment_webhook_events pwe
  where pwe.id = p_webhook_event_id
  for update;

  if not found then
    raise exception 'Webhook event not found' using errcode = 'P0002';
  end if;

  if v_row.processing_status in ('processed', 'ignored') then
    return v_row;
  end if;

  update public.payment_webhook_events pwe
  set
    processing_status = p_status,
    error_message = case
      when p_status = 'failed' then left(coalesce(nullif(trim(p_error_message), ''), 'Webhook processing failed'), 500)
      else null
    end,
    processed_at = case
      when p_status in ('processed', 'ignored') then coalesce(pwe.processed_at, now())
      else pwe.processed_at
    end
  where pwe.id = v_row.id
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.complete_payment_webhook_event(uuid, public.webhook_processing_status, text) from public, anon, authenticated;
grant execute on function public.complete_payment_webhook_event(uuid, public.webhook_processing_status, text) to service_role;

-- ----------------------------------------------------------------------------
-- 7. Preserved Free Booking RPC (price = 0 only; explicitly generates token)
-- Exact compatible signature & return type vs Migrations 05, 07, 11.
-- ----------------------------------------------------------------------------
create or replace function public.book_appointment(
  p_business_id uuid,
  p_service_id uuid,
  p_staff_id uuid,
  p_customer_id uuid,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_start_at timestamptz,
  p_notes text default null
)
returns public.appointments
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_business public.businesses%rowtype;
  v_service public.services%rowtype;
  v_chosen_staff_id uuid;
  v_end_at timestamptz;
  v_blocked_start timestamptz;
  v_blocked_end timestamptz;
  v_local_start timestamp;
  v_local_end timestamp;
  v_local_date date;
  v_dow smallint;
  v_booking_code text;
  v_checkin_token text;
  v_initial_status public.appointment_status;
  v_has_service_staff boolean;
  v_appointment public.appointments%rowtype;
begin
  select * into v_business
  from public.businesses b
  where b.id = p_business_id
    and b.status = 'active'
    and b.is_published = true;

  if not found then
    raise exception 'Business not found or inactive' using errcode = 'P0002';
  end if;

  select * into v_service
  from public.services s
  where s.id = p_service_id
    and s.business_id = p_business_id
    and s.is_active = true;

  if not found then
    raise exception 'Service not found or inactive' using errcode = 'P0002';
  end if;

  if v_service.price > 0 then
    raise exception 'PAYMENT_REQUIRED: Paid services must use checkout payment reservation' using errcode = '22023';
  end if;

  if v_service.mode not in ('appointment_only', 'both') then
    raise exception 'Service does not accept scheduled appointments' using errcode = '22023';
  end if;

  v_end_at := p_start_at + make_interval(mins => v_service.duration_minutes);
  v_blocked_start := p_start_at - make_interval(mins => v_service.buffer_before_minutes);
  v_blocked_end := v_end_at + make_interval(mins => v_service.buffer_after_minutes);

  v_local_start := p_start_at at time zone v_business.timezone;
  v_local_end := v_end_at at time zone v_business.timezone;
  v_local_date := v_local_start::date;
  v_dow := extract(dow from v_local_start)::smallint;

  if p_start_at < now() + make_interval(mins => v_business.min_booking_notice_minutes) then
    raise exception 'Selected time violates minimum booking notice' using errcode = '22023';
  end if;

  if p_start_at > now() + make_interval(days => v_business.max_booking_advance_days) then
    raise exception 'Selected time exceeds maximum advance booking days' using errcode = '22023';
  end if;

  if v_local_end::date <> v_local_date then
    raise exception 'Appointment cannot cross midnight in business timezone' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.business_closures bc
    where bc.business_id = p_business_id and bc.closure_date = v_local_date
  ) then
    raise exception 'Business is closed on the selected date' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.business_hours bh
    where bh.business_id = p_business_id
      and bh.day_of_week = v_dow
      and bh.is_closed = false
      and v_local_start::time >= bh.open_time
      and v_local_end::time <= bh.close_time
  ) then
    raise exception 'Selected time falls outside business operating hours' using errcode = '22023';
  end if;

  select exists (
    select 1 from public.staff_services ss
    where ss.business_id = p_business_id
      and ss.service_id = p_service_id
  ) into v_has_service_staff;

  if p_staff_id is not null then
    perform pg_advisory_xact_lock(hashtext(p_staff_id::text || ':' || v_local_date::text));
  else
    perform pg_advisory_xact_lock(hashtext('book:' || p_business_id::text || ':' || v_local_date::text));
  end if;

  -- Reap expired holds using canonical lock ordering before checking availability:
  -- 1. appointments (FOR UPDATE SKIP LOCKED ordered by id)
  -- 2. payment_orders (FOR UPDATE ordered by id)
  with expired_rows as (
    select a.id
    from public.appointments a
    where a.business_id = p_business_id
      and a.status = 'pending_payment'
      and a.payment_expires_at is not null
      and a.payment_expires_at <= now()
    order by a.id
    for update skip locked
  ),
  upd_apts as (
    update public.appointments a
    set
      status = 'cancelled',
      cancellation_reason = 'Payment session expired',
      cancelled_at = now()
    from expired_rows er
    where a.id = er.id
    returning a.id
  ),
  locked_orders as (
    select po.id
    from public.payment_orders po
    join upd_apts ua on ua.id = po.appointment_id
    where po.status in ('creating_order', 'created')
    order by po.id
    for update
  )
  update public.payment_orders po
  set status = 'expired'
  from locked_orders lo
  where po.id = lo.id;

  if p_staff_id is not null then
    select bm.id into v_chosen_staff_id
    from public.business_members bm
    where bm.id = p_staff_id
      and bm.business_id = p_business_id
      and bm.is_active = true
      and (
        not v_has_service_staff
        or exists (
          select 1 from public.staff_services ss
          where ss.business_id = p_business_id
            and ss.staff_id = bm.id
            and ss.service_id = p_service_id
        )
      )
      and (
        not exists (
          select 1 from public.staff_schedules sc0
          where sc0.business_id = p_business_id
            and sc0.staff_id = bm.id
        )
        or exists (
          select 1 from public.staff_schedules sc
          where sc.business_id = p_business_id
            and sc.staff_id = bm.id
            and sc.day_of_week = v_dow
            and v_local_start::time >= sc.start_time
            and v_local_end::time <= sc.end_time
        )
      )
      and not exists (
        select 1 from public.staff_time_off sto
        where sto.business_id = p_business_id
          and sto.staff_id = bm.id
          and tstzrange(sto.start_at, sto.end_at, '[)') && tstzrange(v_blocked_start, v_blocked_end, '[)')
      )
      and not exists (
        select 1 from public.appointments a
        where a.staff_id = bm.id
          and a.status in ('pending_payment', 'pending', 'confirmed', 'checked_in', 'in_progress')
          and tstzrange(a.blocked_start_at, a.blocked_end_at, '[)') && tstzrange(v_blocked_start, v_blocked_end, '[)')
      );
  else
    select bm.id into v_chosen_staff_id
    from public.business_members bm
    where bm.business_id = p_business_id
      and bm.is_active = true
      and (
        not v_has_service_staff
        or exists (
          select 1 from public.staff_services ss
          where ss.business_id = p_business_id
            and ss.staff_id = bm.id
            and ss.service_id = p_service_id
        )
      )
      and (
        not exists (
          select 1 from public.staff_schedules sc0
          where sc0.business_id = p_business_id
            and sc0.staff_id = bm.id
        )
        or exists (
          select 1 from public.staff_schedules sc
          where sc.business_id = p_business_id
            and sc.staff_id = bm.id
            and sc.day_of_week = v_dow
            and v_local_start::time >= sc.start_time
            and v_local_end::time <= sc.end_time
        )
      )
      and not exists (
        select 1 from public.staff_time_off sto
        where sto.business_id = p_business_id
          and sto.staff_id = bm.id
          and tstzrange(sto.start_at, sto.end_at, '[)') && tstzrange(v_blocked_start, v_blocked_end, '[)')
      )
      and not exists (
        select 1 from public.appointments a
        where a.staff_id = bm.id
          and a.status in ('pending_payment', 'pending', 'confirmed', 'checked_in', 'in_progress')
          and tstzrange(a.blocked_start_at, a.blocked_end_at, '[)') && tstzrange(v_blocked_start, v_blocked_end, '[)')
      )
    order by bm.id asc
    limit 1;
  end if;

  if v_chosen_staff_id is null then
    raise exception 'SLOT_CONFLICT: Selected time slot is unavailable' using errcode = '23P01';
  end if;

  v_booking_code := 'SW-' || upper(substr(encode(extensions.gen_random_bytes(4), 'hex'), 1, 6));
  v_checkin_token := encode(extensions.gen_random_bytes(24), 'hex');
  v_initial_status := case
    when v_business.auto_confirm_bookings then 'confirmed'::public.appointment_status
    else 'pending'::public.appointment_status
  end;

  insert into public.appointments (
    business_id, service_id, staff_id, customer_id, customer_name, customer_email,
    customer_phone, service_name_snapshot, price_snapshot, currency_snapshot,
    start_at, end_at, blocked_start_at, blocked_end_at, status, booking_code, checkin_token, notes,
    payment_required, payment_expires_at
  )
  values (
    p_business_id, p_service_id, v_chosen_staff_id, p_customer_id, p_customer_name,
    p_customer_email, p_customer_phone, v_service.name, v_service.price, v_service.currency,
    p_start_at, v_end_at, v_blocked_start, v_blocked_end, v_initial_status, v_booking_code, v_checkin_token, p_notes,
    false, null
  )
  returning * into v_appointment;

  if p_customer_id is not null then
    insert into public.notifications (user_id, business_id, type, title, body, action_url)
    values (
      p_customer_id, p_business_id,
      case when v_business.auto_confirm_bookings then 'booking_confirmed' else 'booking_requested' end,
      case when v_business.auto_confirm_bookings then 'Appointment confirmed' else 'Booking request received' end,
      format('%s at %s on %s', v_service.name, v_business.name, to_char(v_local_start, 'YYYY-MM-DD HH24:MI')),
      '/account'
    );
  end if;

  insert into public.notification_outbox (idempotency_key, recipient_email, template_name, payload)
  values (
    'booking_created:' || v_appointment.id::text,
    p_customer_email,
    case when v_business.auto_confirm_bookings then 'booking_confirmed' else 'booking_requested' end,
    jsonb_build_object(
      'appointmentId', v_appointment.id,
      'bookingCode', v_appointment.booking_code,
      'status', v_appointment.status,
      'businessName', v_business.name,
      'serviceName', v_service.name,
      'startAt', v_appointment.start_at,
      'timezone', v_business.timezone
    )
  );

  return v_appointment;
end;
$$;

revoke all on function public.book_appointment(uuid, uuid, uuid, uuid, text, text, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.book_appointment(uuid, uuid, uuid, uuid, text, text, text, timestamptz, text) to service_role;

-- ----------------------------------------------------------------------------
-- 8. Payment Checkout Reservation RPC (NULL-safe Idempotency & Slot Hold)
-- ----------------------------------------------------------------------------
create or replace function public.reserve_appointment_for_payment(
  p_business_id uuid,
  p_service_id uuid,
  p_staff_id uuid,
  p_customer_id uuid,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_start_at timestamptz,
  p_notes text default null,
  p_hold_minutes integer default 10,
  p_idempotency_key text default null
)
returns table (
  reservation_outcome text,
  appointment_id uuid,
  payment_order_id uuid,
  payment_account_id uuid,
  provider_order_id text,
  order_status public.payment_order_status,
  booking_code text,
  expected_amount_subunits bigint,
  currency text,
  payment_expires_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_idem_key text;
  v_clean_name text;
  v_clean_email text;
  v_clean_phone text;
  v_business public.businesses%rowtype;
  v_service public.services%rowtype;
  v_payment_account public.business_payment_accounts%rowtype;
  v_existing_apt_id uuid;
  v_existing_apt public.appointments%rowtype;
  v_existing_order public.payment_orders%rowtype;
  v_chosen_staff_id uuid;
  v_end_at timestamptz;
  v_blocked_start timestamptz;
  v_blocked_end timestamptz;
  v_local_start timestamp;
  v_local_end timestamp;
  v_local_date date;
  v_dow smallint;
  v_booking_code text;
  v_has_service_staff boolean;
  v_expires_at timestamptz;
  v_scaled_amount numeric;
  v_amount_subunits bigint;
  v_apt_id uuid;
  v_order_id uuid;
begin
  if p_hold_minutes is null or p_hold_minutes < 5 or p_hold_minutes > 30 then
    raise exception 'INVALID_HOLD_WINDOW: Hold minutes must be between 5 and 30' using errcode = '22023';
  end if;

  v_idem_key := nullif(trim(coalesce(p_idempotency_key, '')), '');
  if v_idem_key is null or char_length(v_idem_key) < 8 then
    raise exception 'INVALID_INPUT: Checkout idempotency key is required' using errcode = '22023';
  end if;

  v_clean_name := nullif(trim(coalesce(p_customer_name, '')), '');
  v_clean_email := nullif(trim(coalesce(p_customer_email, '')), '');
  v_clean_phone := nullif(trim(coalesce(p_customer_phone, '')), '');

  if v_clean_name is null or v_clean_email is null then
    raise exception 'INVALID_INPUT: Customer name and email are required' using errcode = '22023';
  end if;

  -- Serialize simultaneous checkout retries carrying the same idempotency_key
  perform pg_advisory_xact_lock(hashtext('checkout_idem:' || v_idem_key));

  select po.appointment_id into v_existing_apt_id
  from public.payment_orders po
  where po.idempotency_key = v_idem_key;

  if v_existing_apt_id is not null then
    -- Canonical lock order: appointments -> payment_orders
    select * into v_existing_apt
    from public.appointments a
    where a.id = v_existing_apt_id
    for update;

    select * into v_existing_order
    from public.payment_orders po
    where po.appointment_id = v_existing_apt_id
    for update;

    if v_existing_apt.business_id is distinct from p_business_id
       or v_existing_apt.service_id is distinct from p_service_id
       or v_existing_apt.start_at is distinct from p_start_at
       or v_existing_apt.customer_id is distinct from p_customer_id
       or v_existing_order.requested_staff_id is distinct from p_staff_id
       or lower(coalesce(v_existing_apt.customer_email, '')) is distinct from lower(v_clean_email) then
      raise exception 'IDEMPOTENCY_KEY_CONFLICT: Checkout key belongs to a different booking request' using errcode = '23505';
    end if;

    if v_existing_order.status = 'captured' then
      return query
      select
        'already_paid'::text,
        v_existing_apt.id,
        v_existing_order.id,
        v_existing_order.payment_account_id,
        v_existing_order.provider_order_id,
        v_existing_order.status,
        v_existing_apt.booking_code,
        v_existing_order.expected_amount_subunits,
        v_existing_order.currency,
        v_existing_apt.payment_expires_at;
      return;
    end if;

    if v_existing_apt.status = 'pending_payment'
       and v_existing_apt.payment_expires_at is not null
       and v_existing_apt.payment_expires_at > now()
       and v_existing_order.status in ('creating_order', 'created') then
      return query
      select
        case
          when v_existing_order.status = 'created' and v_existing_order.provider_order_id is not null
            then 'reused_order'::text
          else 'resume_order_creation'::text
        end,
        v_existing_apt.id,
        v_existing_order.id,
        v_existing_order.payment_account_id,
        v_existing_order.provider_order_id,
        v_existing_order.status,
        v_existing_apt.booking_code,
        v_existing_order.expected_amount_subunits,
        v_existing_order.currency,
        v_existing_apt.payment_expires_at;
      return;
    end if;

    raise exception 'CHECKOUT_SESSION_EXPIRED: Payment session is no longer active; please start a new booking' using errcode = '22023';
  end if;

  select * into v_business
  from public.businesses b
  where b.id = p_business_id
    and b.status = 'active'
    and b.is_published = true;

  if not found then
    raise exception 'Business not found or inactive' using errcode = 'P0002';
  end if;

  select * into v_service
  from public.services s
  where s.id = p_service_id
    and s.business_id = p_business_id
    and s.is_active = true;

  if not found then
    raise exception 'Service not found or inactive' using errcode = 'P0002';
  end if;

  if v_service.price <= 0 then
    raise exception 'Service does not require payment' using errcode = '22023';
  end if;

  if v_service.mode not in ('appointment_only', 'both') then
    raise exception 'Service does not accept scheduled appointments' using errcode = '22023';
  end if;

  select * into v_payment_account
  from public.business_payment_accounts bpa
  where bpa.business_id = p_business_id
    and bpa.connection_status = 'connected'
    and bpa.access_token_encrypted is not null
    and bpa.public_token is not null;

  if not found then
    raise exception 'PAYMENT_ACCOUNT_NOT_CONNECTED: Business has not connected an active Razorpay account' using errcode = '22023';
  end if;

  if not (v_service.currency = any(v_payment_account.supported_currencies)) then
    raise exception 'UNSUPPORTED_CURRENCY: Service currency % is not enabled for this merchant Razorpay account', v_service.currency
      using errcode = '22023';
  end if;

  -- Supported currency scaling assumes 2-decimal currencies ('INR', 'USD').
  v_scaled_amount := v_service.price * 100;
  if v_scaled_amount <> trunc(v_scaled_amount) then
    raise exception 'INVALID_AMOUNT_PRECISION: Service price has unsupported fractional subunits' using errcode = '22023';
  end if;

  v_amount_subunits := v_scaled_amount::bigint;
  if v_amount_subunits < 100 or v_amount_subunits > 500000000 then
    raise exception 'INVALID_PAYMENT_AMOUNT: Amount must be between 100 and 500000000 subunits' using errcode = '22023';
  end if;

  v_end_at := p_start_at + make_interval(mins => v_service.duration_minutes);
  v_blocked_start := p_start_at - make_interval(mins => v_service.buffer_before_minutes);
  v_blocked_end := v_end_at + make_interval(mins => v_service.buffer_after_minutes);

  v_local_start := p_start_at at time zone v_business.timezone;
  v_local_end := v_end_at at time zone v_business.timezone;
  v_local_date := v_local_start::date;
  v_dow := extract(dow from v_local_start)::smallint;

  if p_start_at < now() + make_interval(mins => v_business.min_booking_notice_minutes) then
    raise exception 'Selected time violates minimum booking notice' using errcode = '22023';
  end if;

  if p_start_at > now() + make_interval(days => v_business.max_booking_advance_days) then
    raise exception 'Selected time exceeds maximum advance booking days' using errcode = '22023';
  end if;

  if v_local_end::date <> v_local_date then
    raise exception 'Appointment cannot cross midnight in business timezone' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.business_closures bc
    where bc.business_id = p_business_id and bc.closure_date = v_local_date
  ) then
    raise exception 'Business is closed on the selected date' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.business_hours bh
    where bh.business_id = p_business_id
      and bh.day_of_week = v_dow
      and bh.is_closed = false
      and v_local_start::time >= bh.open_time
      and v_local_end::time <= bh.close_time
  ) then
    raise exception 'Selected time falls outside business operating hours' using errcode = '22023';
  end if;

  if p_staff_id is not null then
    perform pg_advisory_xact_lock(hashtext(p_staff_id::text || ':' || v_local_date::text));
  else
    perform pg_advisory_xact_lock(hashtext('book:' || p_business_id::text || ':' || v_local_date::text));
  end if;

  -- Reap expired holds using canonical lock ordering:
  -- 1. appointments (FOR UPDATE SKIP LOCKED ordered by id)
  -- 2. payment_orders (FOR UPDATE ordered by id)
  with expired_rows as (
    select a.id
    from public.appointments a
    where a.business_id = p_business_id
      and a.status = 'pending_payment'
      and a.payment_expires_at is not null
      and a.payment_expires_at <= now()
    order by a.id
    for update skip locked
  ),
  upd_apts as (
    update public.appointments a
    set
      status = 'cancelled',
      cancellation_reason = 'Payment session expired',
      cancelled_at = now()
    from expired_rows er
    where a.id = er.id
    returning a.id
  ),
  locked_orders as (
    select po.id
    from public.payment_orders po
    join upd_apts ua on ua.id = po.appointment_id
    where po.status in ('creating_order', 'created')
    order by po.id
    for update
  )
  update public.payment_orders po
  set status = 'expired'
  from locked_orders lo
  where po.id = lo.id;

  select exists (
    select 1 from public.staff_services ss
    where ss.business_id = p_business_id
      and ss.service_id = p_service_id
  ) into v_has_service_staff;

  if p_staff_id is not null then
    select bm.id into v_chosen_staff_id
    from public.business_members bm
    where bm.id = p_staff_id
      and bm.business_id = p_business_id
      and bm.is_active = true
      and (
        not v_has_service_staff
        or exists (
          select 1 from public.staff_services ss
          where ss.business_id = p_business_id and ss.staff_id = bm.id and ss.service_id = p_service_id
        )
      )
      and (
        not exists (
          select 1 from public.staff_schedules sc0 where sc0.business_id = p_business_id and sc0.staff_id = bm.id
        )
        or exists (
          select 1 from public.staff_schedules sc
          where sc.business_id = p_business_id and sc.staff_id = bm.id and sc.day_of_week = v_dow
            and v_local_start::time >= sc.start_time and v_local_end::time <= sc.end_time
        )
      )
      and not exists (
        select 1 from public.staff_time_off sto
        where sto.business_id = p_business_id and sto.staff_id = bm.id
          and tstzrange(sto.start_at, sto.end_at, '[)') && tstzrange(v_blocked_start, v_blocked_end, '[)')
      )
      and not exists (
        select 1 from public.appointments a
        where a.staff_id = bm.id
          and a.status in ('pending_payment', 'pending', 'confirmed', 'checked_in', 'in_progress')
          and tstzrange(a.blocked_start_at, a.blocked_end_at, '[)') && tstzrange(v_blocked_start, v_blocked_end, '[)')
      );
  else
    select bm.id into v_chosen_staff_id
    from public.business_members bm
    where bm.business_id = p_business_id
      and bm.is_active = true
      and (
        not v_has_service_staff
        or exists (
          select 1 from public.staff_services ss
          where ss.business_id = p_business_id and ss.staff_id = bm.id and ss.service_id = p_service_id
        )
      )
      and (
        not exists (
          select 1 from public.staff_schedules sc0 where sc0.business_id = p_business_id and sc0.staff_id = bm.id
        )
        or exists (
          select 1 from public.staff_schedules sc
          where sc.business_id = p_business_id and sc.staff_id = bm.id and sc.day_of_week = v_dow
            and v_local_start::time >= sc.start_time and v_local_end::time <= sc.end_time
        )
      )
      and not exists (
        select 1 from public.staff_time_off sto
        where sto.business_id = p_business_id and sto.staff_id = bm.id
          and tstzrange(sto.start_at, sto.end_at, '[)') && tstzrange(v_blocked_start, v_blocked_end, '[)')
      )
      and not exists (
        select 1 from public.appointments a
        where a.staff_id = bm.id
          and a.status in ('pending_payment', 'pending', 'confirmed', 'checked_in', 'in_progress')
          and tstzrange(a.blocked_start_at, a.blocked_end_at, '[)') && tstzrange(v_blocked_start, v_blocked_end, '[)')
      )
    order by bm.id asc
    limit 1;
  end if;

  if v_chosen_staff_id is null then
    raise exception 'SLOT_CONFLICT: Selected time slot is unavailable' using errcode = '23P01';
  end if;

  v_booking_code := 'SW-' || upper(substr(encode(extensions.gen_random_bytes(4), 'hex'), 1, 6));
  v_expires_at := now() + make_interval(mins => p_hold_minutes);

  insert into public.appointments (
    business_id, service_id, staff_id, customer_id, customer_name, customer_email,
    customer_phone, service_name_snapshot, price_snapshot, currency_snapshot,
    start_at, end_at, blocked_start_at, blocked_end_at, status, booking_code, checkin_token, notes,
    payment_required, payment_expires_at
  )
  values (
    p_business_id, p_service_id, v_chosen_staff_id, p_customer_id, v_clean_name,
    v_clean_email, v_clean_phone, v_service.name, v_service.price, v_service.currency,
    p_start_at, v_end_at, v_blocked_start, v_blocked_end, 'pending_payment', v_booking_code, null, p_notes,
    true, v_expires_at
  )
  returning id into v_apt_id;

  insert into public.payment_orders (
    business_id, appointment_id, payment_account_id, requested_staff_id,
    idempotency_key, expected_amount_subunits, currency, status
  )
  values (
    p_business_id, v_apt_id, v_payment_account.id, p_staff_id,
    v_idem_key, v_amount_subunits, v_service.currency, 'creating_order'
  )
  returning id into v_order_id;

  return query
  select
    'created_hold'::text,
    v_apt_id,
    v_order_id,
    v_payment_account.id,
    null::text,
    'creating_order'::public.payment_order_status,
    v_booking_code,
    v_amount_subunits,
    v_service.currency,
    v_expires_at;
end;
$$;

revoke all on function public.reserve_appointment_for_payment(uuid, uuid, uuid, uuid, text, text, text, timestamptz, text, integer, text) from public, anon, authenticated;
grant execute on function public.reserve_appointment_for_payment(uuid, uuid, uuid, uuid, text, text, text, timestamptz, text, integer, text) to service_role;

-- Attach provider order ID safely; verifies active unexpired pending_payment hold
create or replace function public.attach_provider_order(
  p_payment_order_id uuid,
  p_business_id uuid,
  p_provider_order_id text
)
returns public.payment_orders
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_clean_order_id text;
  v_apt_id uuid;
  v_apt public.appointments%rowtype;
  v_order public.payment_orders%rowtype;
begin
  v_clean_order_id := nullif(trim(coalesce(p_provider_order_id, '')), '');
  if v_clean_order_id is null then
    raise exception 'INVALID_INPUT: Provider order ID is required' using errcode = '22023';
  end if;

  select po.appointment_id into v_apt_id
  from public.payment_orders po
  where po.id = p_payment_order_id
    and po.business_id = p_business_id;

  if v_apt_id is null then
    raise exception 'Payment order not found' using errcode = 'P0002';
  end if;

  -- Canonical lock order: appointments -> payment_orders
  select * into v_apt
  from public.appointments a
  where a.id = v_apt_id
  for update;

  select * into v_order
  from public.payment_orders po
  where po.id = p_payment_order_id
  for update;

  if v_order.provider_order_id is not null then
    if v_order.provider_order_id = v_clean_order_id then
      return v_order;
    end if;
    raise exception 'PROVIDER_ORDER_CONFLICT: Payment order already linked to %', v_order.provider_order_id
      using errcode = '23505';
  end if;

  if v_apt.status <> 'pending_payment'
     or v_apt.payment_expires_at is null
     or v_apt.payment_expires_at <= now() then
    raise exception 'CHECKOUT_SESSION_EXPIRED: Cannot attach order because reservation hold is no longer active'
      using errcode = '22023';
  end if;

  if v_order.status <> 'creating_order' then
    raise exception 'Cannot attach provider order in status %', v_order.status using errcode = '22023';
  end if;

  update public.payment_orders po
  set
    provider_order_id = v_clean_order_id,
    status = 'created'
  where po.id = v_order.id
  returning * into v_order;

  return v_order;
end;
$$;

revoke all on function public.attach_provider_order(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.attach_provider_order(uuid, uuid, text) to service_role;

-- ----------------------------------------------------------------------------
-- 9. Atomic Idempotent Payment Confirmation & Strict Expiry Guard
-- ----------------------------------------------------------------------------
create or replace function public.confirm_paid_appointment(
  p_provider_order_id text,
  p_provider_payment_id text,
  p_paid_amount_subunits bigint,
  p_paid_currency text,
  p_verified_via text,
  p_provider_captured_at timestamptz default null
)
returns table (
  outcome text,
  appointment_id uuid,
  payment_order_id uuid,
  business_id uuid,
  appointment_status public.appointment_status,
  booking_code text,
  checkin_token text
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_clean_order_id text;
  v_clean_payment_id text;
  v_clean_currency text;
  v_clean_via text;
  v_apt_id uuid;
  v_order public.payment_orders%rowtype;
  v_apt public.appointments%rowtype;
  v_business public.businesses%rowtype;
  v_next_status public.appointment_status;
  v_local_start timestamp;
  v_capture_timing text;
  v_was_unexpired boolean;
begin
  v_clean_order_id := nullif(trim(coalesce(p_provider_order_id, '')), '');
  v_clean_payment_id := nullif(trim(coalesce(p_provider_payment_id, '')), '');
  v_clean_currency := upper(nullif(trim(coalesce(p_paid_currency, '')), ''));
  v_clean_via := nullif(trim(coalesce(p_verified_via, '')), '');

  if v_clean_order_id is null then
    raise exception 'INVALID_INPUT: Provider order ID is required' using errcode = '22023';
  end if;

  if v_clean_payment_id is null then
    raise exception 'INVALID_INPUT: Provider payment ID is required' using errcode = '22023';
  end if;

  if p_paid_amount_subunits is null or p_paid_amount_subunits <= 0 then
    raise exception 'INVALID_INPUT: Paid amount must be a positive integer' using errcode = '22023';
  end if;

  if v_clean_currency is null or v_clean_currency !~ '^[A-Z]{3}$' then
    raise exception 'INVALID_INPUT: Paid currency must be a valid 3-letter ISO code' using errcode = '22023';
  end if;

  if v_clean_via is null or v_clean_via not in ('checkout_verify', 'webhook') then
    raise exception 'INVALID_INPUT: Verification source must be checkout_verify or webhook' using errcode = '22023';
  end if;

  select po.appointment_id into v_apt_id
  from public.payment_orders po
  where po.provider_order_id = v_clean_order_id;

  if v_apt_id is null then
    raise exception 'Payment order not found' using errcode = 'P0002';
  end if;

  -- Canonical lock order: appointments -> payment_orders
  select * into v_apt
  from public.appointments a
  where a.id = v_apt_id
  for update;

  select * into v_order
  from public.payment_orders po
  where po.appointment_id = v_apt_id
  for update;

  select * into v_business
  from public.businesses b
  where b.id = v_order.business_id;

  if v_apt.business_id <> v_order.business_id then
    raise exception 'Payment order business mismatch' using errcode = '22023';
  end if;

  -- Idempotent replay guards
  if v_order.status = 'captured'
     and v_apt.status in ('pending', 'confirmed', 'checked_in', 'in_progress', 'completed') then
    if v_order.provider_payment_id is not null
       and v_order.provider_payment_id <> v_clean_payment_id then
      raise exception 'PAYMENT_ID_CONFLICT: Order already captured with different payment ID' using errcode = '23505';
    end if;
    return query
    select 'already_confirmed'::text, v_apt.id, v_order.id, v_apt.business_id, v_apt.status, v_apt.booking_code, v_apt.checkin_token;
    return;
  end if;

  if v_order.provider_payment_id is not null
     and v_order.provider_payment_id <> v_clean_payment_id then
    raise exception 'PAYMENT_ID_CONFLICT: Order already bound to different payment ID' using errcode = '23505';
  end if;

  if v_order.status = 'amount_mismatch' then
    return query
    select 'amount_mismatch_refund_required'::text, v_apt.id, v_order.id, v_apt.business_id, v_apt.status, v_apt.booking_code, v_apt.checkin_token;
    return;
  end if;

  if v_order.status = 'late_payment_refund_required' then
    return query
    select coalesce(v_order.late_capture_classification, 'capture_timing_unknown'),
      v_apt.id, v_order.id, v_apt.business_id, v_apt.status, v_apt.booking_code, v_apt.checkin_token;
    return;
  end if;

  -- Record actual captured amount & currency first; flag mismatch cleanly
  -- even on overpayments without failing DB constraints, and immediately release
  -- any pending_payment hold so mismatched attempts never linger blocking slots.
  if p_paid_amount_subunits <> v_order.expected_amount_subunits
     or v_clean_currency <> upper(v_order.currency) then
    if v_apt.status = 'pending_payment' then
      update public.appointments a
      set
        status = 'cancelled',
        cancellation_reason = 'Payment amount or currency mismatch',
        cancelled_at = now()
      where a.id = v_apt.id
      returning * into v_apt;
    end if;

    update public.payment_orders po
    set
      provider_payment_id = coalesce(po.provider_payment_id, v_clean_payment_id),
      captured_amount_subunits = coalesce(po.captured_amount_subunits, p_paid_amount_subunits),
      captured_currency = coalesce(po.captured_currency, v_clean_currency),
      provider_captured_at = coalesce(po.provider_captured_at, p_provider_captured_at),
      status = 'amount_mismatch',
      refund_status = case
        when po.refund_status in ('refund_requested', 'refund_pending', 'refund_processed') then po.refund_status
        else 'refund_required'::public.payment_refund_status
      end,
      refund_amount_subunits = coalesce(po.refund_amount_subunits, p_paid_amount_subunits),
      failure_reason = format(
        'Captured %s %s does not match expected %s %s',
        p_paid_amount_subunits, v_clean_currency, v_order.expected_amount_subunits, v_order.currency
      ),
      verified_via = v_clean_via,
      verified_at = coalesce(po.verified_at, now())
    where po.id = v_order.id;

    insert into public.audit_logs (business_id, action, target_type, target_id, metadata)
    values (
      v_order.business_id,
      'payment.amount_mismatch_refund_required',
      'payment_order',
      v_order.id::text,
      jsonb_build_object(
        'appointmentId', v_apt.id,
        'appointmentStatus', v_apt.status,
        'providerOrderId', v_clean_order_id,
        'providerPaymentId', v_clean_payment_id,
        'expectedAmount', v_order.expected_amount_subunits,
        'expectedCurrency', v_order.currency,
        'capturedAmount', p_paid_amount_subunits,
        'capturedCurrency', v_clean_currency
      )
    );

    return query
    select 'amount_mismatch_refund_required'::text, v_apt.id, v_order.id, v_apt.business_id, v_apt.status, v_apt.booking_code, v_apt.checkin_token;
    return;
  end if;

  -- Strict expiry validation: never confirm against an expired hold even if expiry worker has not run
  v_was_unexpired := (
    v_apt.status = 'pending_payment'
    and v_apt.payment_expires_at is not null
    and v_apt.payment_expires_at > now()
  );

  if not v_was_unexpired then
    v_capture_timing := case
      when p_provider_captured_at is null or v_apt.payment_expires_at is null then 'capture_timing_unknown'
      when p_provider_captured_at <= v_apt.payment_expires_at then 'captured_before_expiry_reported_late'
      else 'captured_after_expiry'
    end;

    -- If hold is still in pending_payment past expiry, release it cleanly as cancelled
    if v_apt.status = 'pending_payment' then
      update public.appointments a
      set
        status = 'cancelled',
        cancellation_reason = 'Payment hold expired before verification',
        cancelled_at = now()
      where a.id = v_apt.id
      returning * into v_apt;
    end if;

    update public.payment_orders po
    set
      provider_payment_id = coalesce(po.provider_payment_id, v_clean_payment_id),
      captured_amount_subunits = coalesce(po.captured_amount_subunits, p_paid_amount_subunits),
      captured_currency = coalesce(po.captured_currency, v_clean_currency),
      provider_captured_at = coalesce(po.provider_captured_at, p_provider_captured_at),
      late_capture_classification = coalesce(po.late_capture_classification, v_capture_timing),
      status = 'late_payment_refund_required',
      refund_status = case
        when po.refund_status in ('refund_requested', 'refund_pending', 'refund_processed') then po.refund_status
        else 'refund_required'::public.payment_refund_status
      end,
      refund_amount_subunits = coalesce(po.refund_amount_subunits, p_paid_amount_subunits),
      failure_reason = format(
        'Payment captured (%s) for expired or invalid hold (%s)',
        v_capture_timing, v_apt.status
      ),
      verified_via = v_clean_via,
      verified_at = coalesce(po.verified_at, now())
    where po.id = v_order.id;

    insert into public.audit_logs (business_id, action, target_type, target_id, metadata)
    values (
      v_order.business_id,
      'payment.late_capture_refund_required',
      'payment_order',
      v_order.id::text,
      jsonb_build_object(
        'appointmentId', v_apt.id,
        'appointmentStatus', v_apt.status,
        'classification', v_capture_timing,
        'providerOrderId', v_clean_order_id,
        'providerPaymentId', v_clean_payment_id,
        'providerCapturedAt', p_provider_captured_at,
        'paymentExpiresAt', v_apt.payment_expires_at
      )
    );

    return query
    select v_capture_timing, v_apt.id, v_order.id, v_apt.business_id, v_apt.status, v_apt.booking_code, v_apt.checkin_token;
    return;
  end if;

  v_next_status := case
    when v_business.auto_confirm_bookings then 'confirmed'::public.appointment_status
    else 'pending'::public.appointment_status
  end;
  v_local_start := v_apt.start_at at time zone v_business.timezone;

  update public.payment_orders po
  set
    provider_payment_id = v_clean_payment_id,
    captured_amount_subunits = p_paid_amount_subunits,
    captured_currency = v_clean_currency,
    provider_captured_at = coalesce(po.provider_captured_at, p_provider_captured_at),
    status = 'captured',
    verified_via = v_clean_via,
    verified_at = now()
  where po.id = v_order.id;

  -- Generate usable checkin_token strictly AFTER verified unexpired payment
  update public.appointments a
  set
    status = v_next_status,
    checkin_token = coalesce(a.checkin_token, encode(extensions.gen_random_bytes(24), 'hex')),
    payment_expires_at = null
  where a.id = v_apt.id
  returning * into v_apt;

  if v_apt.customer_id is not null then
    insert into public.notifications (user_id, business_id, type, title, body, action_url)
    values (
      v_apt.customer_id, v_apt.business_id,
      case when v_business.auto_confirm_bookings then 'booking_confirmed' else 'booking_requested' end,
      case when v_business.auto_confirm_bookings then 'Appointment confirmed' else 'Booking request received' end,
      format('%s at %s on %s', v_apt.service_name_snapshot, v_business.name, to_char(v_local_start, 'YYYY-MM-DD HH24:MI')),
      '/account'
    );
  end if;

  insert into public.notification_outbox (idempotency_key, recipient_email, template_name, payload)
  values (
    'booking_created:' || v_apt.id::text,
    v_apt.customer_email,
    case when v_business.auto_confirm_bookings then 'booking_confirmed' else 'booking_requested' end,
    jsonb_build_object(
      'appointmentId', v_apt.id,
      'bookingCode', v_apt.booking_code,
      'status', v_apt.status,
      'businessName', v_business.name,
      'serviceName', v_apt.service_name_snapshot,
      'startAt', v_apt.start_at,
      'timezone', v_business.timezone
    )
  )
  on conflict (idempotency_key) do nothing;

  return query
  select 'confirmed'::text, v_apt.id, v_order.id, v_apt.business_id, v_apt.status, v_apt.booking_code, v_apt.checkin_token;
end;
$$;

revoke all on function public.confirm_paid_appointment(text, text, bigint, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.confirm_paid_appointment(text, text, bigint, text, text, timestamptz) to service_role;

-- ----------------------------------------------------------------------------
-- 10. Expiry, Abort Release & Refund-Attempt Ledger RPCs
-- ----------------------------------------------------------------------------
create or replace function public.expire_unpaid_appointments(p_limit integer default 200)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer := 0;
begin
  -- Canonical lock order:
  -- 1. appointments (FOR UPDATE SKIP LOCKED ordered by id)
  -- 2. payment_orders (FOR UPDATE ordered by id)
  with expired_rows as (
    select a.id
    from public.appointments a
    where a.status = 'pending_payment'
      and a.payment_expires_at is not null
      and a.payment_expires_at <= now()
    order by a.id
    limit greatest(1, least(coalesce(p_limit, 200), 1000))
    for update skip locked
  ),
  upd_apts as (
    update public.appointments a
    set
      status = 'cancelled',
      cancellation_reason = 'Payment session expired',
      cancelled_at = now()
    from expired_rows er
    where a.id = er.id
    returning a.id
  ),
  locked_orders as (
    select po.id
    from public.payment_orders po
    join upd_apts ua on ua.id = po.appointment_id
    where po.status in ('creating_order', 'created')
    order by po.id
    for update
  ),
  upd_orders as (
    update public.payment_orders po
    set status = 'expired'
    from locked_orders lo
    where po.id = lo.id
    returning po.id
  )
  select (select count(*)::integer from upd_apts) into v_count;

  return coalesce(v_count, 0);
end;
$$;

revoke all on function public.expire_unpaid_appointments(integer) from public, anon, authenticated;
grant execute on function public.expire_unpaid_appointments(integer) to service_role;

create or replace function public.release_unpaid_appointment(
  p_appointment_id uuid,
  p_reason text default 'Payment checkout cancelled'
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_apt public.appointments%rowtype;
  v_order public.payment_orders%rowtype;
begin
  -- Canonical lock order: appointments -> payment_orders
  select * into v_apt
  from public.appointments a
  where a.id = p_appointment_id
  for update;

  if not found or v_apt.status <> 'pending_payment' then
    return false;
  end if;

  select * into v_order
  from public.payment_orders po
  where po.appointment_id = v_apt.id
  for update;

  if found and v_order.status = 'captured' then
    return false;
  end if;

  update public.appointments a
  set
    status = 'cancelled',
    cancellation_reason = left(coalesce(nullif(trim(p_reason), ''), 'Payment checkout cancelled'), 300),
    cancelled_at = now()
  where a.id = v_apt.id;

  if found and v_order.status in ('creating_order', 'created') then
    update public.payment_orders po
    set
      status = 'cancelled',
      failure_reason = left(coalesce(nullif(trim(p_reason), ''), 'Payment checkout cancelled'), 300)
    where po.id = v_order.id;
  end if;

  return true;
end;
$$;

revoke all on function public.release_unpaid_appointment(uuid, text) from public, anon, authenticated;
grant execute on function public.release_unpaid_appointment(uuid, text) to service_role;

-- Claim or safely reconcile a refund attempt using payment_refund_attempts.
-- Supports new attempt_number + idempotency_key after failed attempts without overwriting history.
drop function if exists public.claim_payment_refund(uuid, text, uuid);
create or replace function public.claim_payment_refund(
  p_payment_order_id uuid,
  p_reason text default null,
  p_requested_by uuid default null,
  p_refund_amount_subunits bigint default null
)
returns table (
  claim_outcome text,
  claimed boolean,
  requires_provider_reconciliation boolean,
  refund_attempt_id uuid,
  attempt_number integer,
  refund_idempotency_key text,
  business_id uuid,
  appointment_id uuid,
  payment_account_id uuid,
  provider_payment_id text,
  intended_amount_subunits bigint,
  currency text,
  refund_status public.payment_refund_status,
  provider_refund_id text
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_apt_id uuid;
  v_order public.payment_orders%rowtype;
  v_active_attempt public.payment_refund_attempts%rowtype;
  v_last_attempt_num integer;
  v_processed_sum bigint;
  v_remaining_subunits bigint;
  v_target_amount bigint;
  v_clean_currency text;
  v_idem_key text;
begin
  select po.appointment_id into v_apt_id
  from public.payment_orders po
  where po.id = p_payment_order_id;

  if v_apt_id is null then
    raise exception 'Payment order not found' using errcode = 'P0002';
  end if;

  -- Canonical lock order: appointments -> payment_orders -> payment_refund_attempts
  perform 1 from public.appointments a where a.id = v_apt_id for update;

  select * into v_order
  from public.payment_orders po
  where po.id = p_payment_order_id
  for update;

  if v_order.provider_payment_id is null
     or v_order.captured_amount_subunits is null
     or v_order.status not in ('captured', 'amount_mismatch', 'late_payment_refund_required') then
    return query
    select
      'not_eligible'::text,
      false,
      false,
      null::uuid,
      null::integer,
      null::text,
      v_order.business_id,
      v_order.appointment_id,
      v_order.payment_account_id,
      v_order.provider_payment_id,
      v_order.captured_amount_subunits,
      coalesce(v_order.captured_currency, v_order.currency),
      v_order.refund_status,
      null::text;
    return;
  end if;

  select * into v_active_attempt
  from public.payment_refund_attempts pra
  where pra.payment_order_id = v_order.id
    and pra.status in ('refund_requested', 'refund_pending')
  order by pra.attempt_number desc, pra.id desc
  limit 1
  for update;

  if found then
    if v_active_attempt.status = 'refund_pending' then
      return query
      select
        'already_in_progress_or_processed'::text,
        false,
        false,
        v_active_attempt.id,
        v_active_attempt.attempt_number,
        v_active_attempt.idempotency_key,
        v_order.business_id,
        v_order.appointment_id,
        v_order.payment_account_id,
        v_order.provider_payment_id,
        v_active_attempt.intended_amount_subunits,
        v_active_attempt.currency,
        v_active_attempt.status,
        v_active_attempt.provider_refund_id;
      return;
    end if;

    -- Active attempt is still refund_requested (timeout/in-flight uncertainty):
    -- Server must reconcile via GET /v1/payments/:id/refunds before retrying.
    return query
    select
      'reconcile_uncertain_request'::text,
      false,
      true,
      v_active_attempt.id,
      v_active_attempt.attempt_number,
      v_active_attempt.idempotency_key,
      v_order.business_id,
      v_order.appointment_id,
      v_order.payment_account_id,
      v_order.provider_payment_id,
      v_active_attempt.intended_amount_subunits,
      v_active_attempt.currency,
      v_active_attempt.status,
      v_active_attempt.provider_refund_id;
    return;
  end if;

  select coalesce(sum(coalesce(pra.provider_refund_amount_subunits, pra.intended_amount_subunits)), 0)::bigint
  into v_processed_sum
  from public.payment_refund_attempts pra
  where pra.payment_order_id = v_order.id
    and pra.status = 'refund_processed';

  v_remaining_subunits := v_order.captured_amount_subunits - v_processed_sum;

  if v_remaining_subunits <= 0 then
    return query
    select
      'already_in_progress_or_processed'::text,
      false,
      false,
      null::uuid,
      null::integer,
      null::text,
      v_order.business_id,
      v_order.appointment_id,
      v_order.payment_account_id,
      v_order.provider_payment_id,
      0::bigint,
      upper(coalesce(v_order.captured_currency, v_order.currency)),
      'refund_processed'::public.payment_refund_status,
      null::text;
    return;
  end if;

  if p_refund_amount_subunits is not null then
    if p_refund_amount_subunits <= 0 then
      raise exception 'INVALID_INPUT: Refund amount must be positive' using errcode = '22023';
    end if;
    if p_refund_amount_subunits > v_remaining_subunits then
      raise exception 'REFUND_AMOUNT_EXCEEDS_CAPTURED: Requested refund % exceeds remaining refundable balance %',
        p_refund_amount_subunits, v_remaining_subunits
        using errcode = '22023';
    end if;
    v_target_amount := p_refund_amount_subunits;
  else
    v_target_amount := v_remaining_subunits;
  end if;

  select coalesce(max(pra.attempt_number), 0) into v_last_attempt_num
  from public.payment_refund_attempts pra
  where pra.payment_order_id = v_order.id;

  v_last_attempt_num := v_last_attempt_num + 1;
  v_clean_currency := upper(coalesce(v_order.captured_currency, v_order.currency));
  v_idem_key := 'rfnd_' || replace(v_order.id::text, '-', '') || '_' || v_last_attempt_num::text;

  insert into public.payment_refund_attempts (
    business_id, payment_order_id, appointment_id, attempt_number,
    idempotency_key, provider_payment_id, intended_amount_subunits, currency,
    status, reason, requested_by
  )
  values (
    v_order.business_id, v_order.id, v_order.appointment_id, v_last_attempt_num,
    v_idem_key, v_order.provider_payment_id, v_target_amount, v_clean_currency,
    'refund_requested', coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Appointment cancelled or refund required'), p_requested_by
  )
  returning * into v_active_attempt;

  update public.payment_orders po
  set
    refund_status = 'refund_requested',
    refund_amount_subunits = greatest(coalesce(po.refund_amount_subunits, 0), v_processed_sum + v_target_amount)
  where po.id = v_order.id;

  return query
  select
    'claimed'::text,
    true,
    false,
    v_active_attempt.id,
    v_active_attempt.attempt_number,
    v_active_attempt.idempotency_key,
    v_order.business_id,
    v_order.appointment_id,
    v_order.payment_account_id,
    v_order.provider_payment_id,
    v_active_attempt.intended_amount_subunits,
    v_active_attempt.currency,
    v_active_attempt.status,
    v_active_attempt.provider_refund_id;
end;
$$;

revoke all on function public.claim_payment_refund(uuid, text, uuid, bigint) from public, anon, authenticated;
grant execute on function public.claim_payment_refund(uuid, text, uuid, bigint) to service_role;

-- Record provider-confirmed refund outcome against the matching refund attempt.
-- Enforces strict amount match vs attempt.intended_amount_subunits, payment ID,
-- currency, refund ID binding, and per-attempt monotonic timestamps.
create or replace function public.record_payment_refund_outcome(
  p_payment_order_id uuid,
  p_refund_attempt_id uuid,
  p_provider_payment_id text,
  p_provider_refund_id text,
  p_provider_status text,
  p_refund_amount_subunits bigint,
  p_refund_currency text,
  p_failure_reason text default null,
  p_provider_event_at timestamptz default null
)
returns public.payment_refund_attempts
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_clean_payment_id text;
  v_clean_refund_id text;
  v_clean_status text;
  v_clean_currency text;
  v_apt_id uuid;
  v_order public.payment_orders%rowtype;
  v_attempt public.payment_refund_attempts%rowtype;
  v_next_status public.payment_refund_status;
  v_total_processed bigint;
  v_order_refund_status public.payment_refund_status;
begin
  v_clean_payment_id := nullif(trim(coalesce(p_provider_payment_id, '')), '');
  v_clean_refund_id := nullif(trim(coalesce(p_provider_refund_id, '')), '');
  v_clean_status := lower(nullif(trim(coalesce(p_provider_status, '')), ''));
  v_clean_currency := upper(nullif(trim(coalesce(p_refund_currency, '')), ''));

  if v_clean_payment_id is null then
    raise exception 'INVALID_INPUT: Provider payment ID is required' using errcode = '22023';
  end if;

  if v_clean_status is null or v_clean_status not in ('created', 'pending', 'processed', 'failed') then
    raise exception 'INVALID_INPUT: Unsupported provider refund status %', coalesce(p_provider_status, 'NULL')
      using errcode = '22023';
  end if;

  if v_clean_status in ('created', 'pending', 'processed') and v_clean_refund_id is null then
    raise exception 'INVALID_INPUT: Provider refund ID is required for status %', v_clean_status
      using errcode = '22023';
  end if;

  if p_refund_amount_subunits is null or p_refund_amount_subunits <= 0 then
    raise exception 'INVALID_INPUT: Refund amount must be positive' using errcode = '22023';
  end if;

  if v_clean_currency is null or v_clean_currency !~ '^[A-Z]{3}$' then
    raise exception 'INVALID_INPUT: Refund currency must be a valid 3-letter ISO code' using errcode = '22023';
  end if;

  if p_payment_order_id is not null then
    select po.appointment_id into v_apt_id
    from public.payment_orders po
    where po.id = p_payment_order_id;
  elsif p_refund_attempt_id is not null then
    select pra.appointment_id into v_apt_id
    from public.payment_refund_attempts pra
    where pra.id = p_refund_attempt_id;
  elsif v_clean_refund_id is not null then
    select pra.appointment_id into v_apt_id
    from public.payment_refund_attempts pra
    where pra.provider_refund_id = v_clean_refund_id;
  end if;

  if v_apt_id is null then
    raise exception 'Payment order or refund attempt not found' using errcode = 'P0002';
  end if;

  -- Canonical lock order: appointments -> payment_orders -> payment_refund_attempts
  perform 1 from public.appointments a where a.id = v_apt_id for update;

  select * into v_order
  from public.payment_orders po
  where po.appointment_id = v_apt_id
  for update;

  if v_order.provider_payment_id is distinct from v_clean_payment_id then
    raise exception 'REFUND_PAYMENT_MISMATCH: Payment ID does not match order' using errcode = '22023';
  end if;

  if p_refund_attempt_id is not null then
    select * into v_attempt
    from public.payment_refund_attempts pra
    where pra.id = p_refund_attempt_id
      and pra.payment_order_id = v_order.id
    for update;
  elsif v_clean_refund_id is not null then
    select * into v_attempt
    from public.payment_refund_attempts pra
    where pra.provider_refund_id = v_clean_refund_id
      and pra.payment_order_id = v_order.id
    for update;

    if not found then
      select * into v_attempt
      from public.payment_refund_attempts pra
      where pra.payment_order_id = v_order.id
        and pra.status = 'refund_requested'
        and pra.provider_refund_id is null
      order by pra.attempt_number desc, pra.id desc
      limit 1
      for update;
    end if;
  else
    select * into v_attempt
    from public.payment_refund_attempts pra
    where pra.payment_order_id = v_order.id
      and pra.status in ('refund_requested', 'refund_pending')
    order by pra.attempt_number desc, pra.id desc
    limit 1
    for update;
  end if;

  if not found then
    raise exception 'REFUND_ATTEMPT_NOT_FOUND: Matching refund attempt not found' using errcode = 'P0002';
  end if;

  if v_attempt.provider_payment_id is distinct from v_clean_payment_id then
    raise exception 'REFUND_PAYMENT_MISMATCH: Payment ID does not match refund attempt' using errcode = '22023';
  end if;

  if upper(v_attempt.currency) <> v_clean_currency then
    raise exception 'REFUND_CURRENCY_MISMATCH: Refund currency % does not match attempt currency %',
      v_clean_currency, v_attempt.currency
      using errcode = '22023';
  end if;

  if p_refund_amount_subunits <> v_attempt.intended_amount_subunits then
    raise exception 'REFUND_AMOUNT_MISMATCH: Provider refund amount % differs from intended attempt amount %',
      p_refund_amount_subunits, v_attempt.intended_amount_subunits
      using errcode = '22023';
  end if;

  if v_order.captured_amount_subunits is null
     or p_refund_amount_subunits > v_order.captured_amount_subunits then
    raise exception 'REFUND_AMOUNT_EXCEEDS_CAPTURED: Refund exceeds actual captured amount' using errcode = '22023';
  end if;

  if v_attempt.provider_refund_id is not null
     and v_clean_refund_id is not null
     and v_attempt.provider_refund_id <> v_clean_refund_id then
    raise exception 'REFUND_ID_CONFLICT: Refund attempt already bound to %', v_attempt.provider_refund_id
      using errcode = '23505';
  end if;

  -- Per-attempt monotonic protection: never downgrade processed or apply older events
  if v_attempt.status = 'refund_processed' then
    return v_attempt;
  end if;

  if p_provider_event_at is not null
     and v_attempt.last_provider_event_at is not null
     and p_provider_event_at < v_attempt.last_provider_event_at then
    return v_attempt;
  end if;

  v_next_status := case v_clean_status
    when 'processed' then 'refund_processed'::public.payment_refund_status
    when 'pending' then 'refund_pending'::public.payment_refund_status
    when 'created' then 'refund_pending'::public.payment_refund_status
    else 'refund_failed'::public.payment_refund_status
  end;

  update public.payment_refund_attempts pra
  set
    provider_refund_id = coalesce(pra.provider_refund_id, v_clean_refund_id),
    provider_refund_amount_subunits = coalesce(pra.provider_refund_amount_subunits, p_refund_amount_subunits),
    provider_status = v_clean_status,
    status = v_next_status,
    failure_reason = case
      when v_next_status = 'refund_failed'
        then left(coalesce(nullif(trim(p_failure_reason), ''), 'Provider refund failed'), 500)
      else null
    end,
    last_provider_event_at = coalesce(p_provider_event_at, pra.last_provider_event_at, now()),
    processed_at = case
      when v_next_status = 'refund_processed' then coalesce(pra.processed_at, now())
      else pra.processed_at
    end
  where pra.id = v_attempt.id
  returning * into v_attempt;

  -- Synchronize cumulative refund state on payment_orders cleanly across partial/full attempts
  select coalesce(sum(coalesce(pra.provider_refund_amount_subunits, pra.intended_amount_subunits)), 0)::bigint
  into v_total_processed
  from public.payment_refund_attempts pra
  where pra.payment_order_id = v_order.id
    and pra.status = 'refund_processed';

  if v_order.refund_status <> 'refund_processed'
     and (
       v_next_status = 'refund_processed'
       or not exists (
         select 1 from public.payment_refund_attempts pra
         where pra.payment_order_id = v_order.id
           and pra.attempt_number > v_attempt.attempt_number
       )
     ) then
    v_order_refund_status := case
      when v_total_processed >= v_order.captured_amount_subunits then 'refund_processed'::public.payment_refund_status
      when v_next_status = 'refund_processed' and v_total_processed > 0 then 'refund_partially_processed'::public.payment_refund_status
      when v_next_status = 'refund_failed' and v_total_processed > 0 then 'refund_partially_processed'::public.payment_refund_status
      else v_next_status
    end;

    update public.payment_orders po
    set
      refund_status = v_order_refund_status,
      refund_amount_subunits = case
        when v_total_processed > 0 then v_total_processed
        else coalesce(po.refund_amount_subunits, p_refund_amount_subunits)
      end,
      refunded_at = case
        when v_order_refund_status in ('refund_processed', 'refund_partially_processed')
          then coalesce(po.refunded_at, v_attempt.processed_at, now())
        else po.refunded_at
      end
    where po.id = v_order.id;
  end if;

  return v_attempt;
end;
$$;

revoke all on function public.record_payment_refund_outcome(uuid, uuid, text, text, text, bigint, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.record_payment_refund_outcome(uuid, uuid, text, text, text, bigint, text, text, timestamptz) to service_role;

-- ----------------------------------------------------------------------------
-- 11. Analytics RPC: exclude unpaid & expired-unpaid checkout attempts cleanly,
-- preserve genuine paid cancellations, and keep revenue separated by currency.
-- Exact compatible signature & return type (jsonb) vs Migration 05.
-- ----------------------------------------------------------------------------
create or replace function public.analytics_business_summary(
  p_business_id uuid,
  p_start_date date,
  p_end_date date,
  p_service_id uuid default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
stable
as $$
declare
  v_tz text;
  v_is_revenue_viewer boolean;
  v_result jsonb;
begin
  if not private.is_business_member(p_business_id) and not private.is_platform_admin() then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  select b.timezone into v_tz from public.businesses b where b.id = p_business_id;
  if v_tz is null then
    raise exception 'Business not found' using errcode = 'P0002';
  end if;

  v_is_revenue_viewer := private.is_business_owner(p_business_id) or private.is_platform_admin();

  -- Exclude active pending_payment holds AND expired/aborted unpaid holds
  -- (payment_required = true AND checkin_token IS NULL -> never paid/confirmed),
  -- while preserving genuine cancellations of free and paid bookings.
  with apt_window as (
    select
      a.*,
      (a.start_at at time zone v_tz)::date as local_date,
      extract(hour from (a.start_at at time zone v_tz))::int as local_hour
    from public.appointments a
    where a.business_id = p_business_id
      and a.status <> 'pending_payment'
      and not (a.payment_required = true and a.checkin_token is null)
      and (a.start_at at time zone v_tz)::date between p_start_date and p_end_date
      and (p_service_id is null or a.service_id = p_service_id)
  ),
  queue_window as (
    select
      qt.*,
      (qt.joined_at at time zone v_tz)::date as local_date
    from public.queue_tickets qt
    where qt.business_id = p_business_id
      and (qt.joined_at at time zone v_tz)::date between p_start_date and p_end_date
      and (p_service_id is null or qt.service_id = p_service_id)
  ),
  rev_by_currency as (
    select
      currency_snapshot as currency,
      coalesce(sum(price_snapshot), 0) as amount
    from apt_window
    where status = 'completed'
    group by currency_snapshot
  )
  select jsonb_build_object(
    'kpis', jsonb_build_object(
      'totalAppointments', (select count(*) from apt_window),
      'completedAppointments', (select count(*) from apt_window where status = 'completed'),
      'cancelledAppointments', (select count(*) from apt_window where status = 'cancelled'),
      'noShowAppointments', (select count(*) from apt_window where status = 'no_show'),
      'totalQueueTickets', (select count(*) from queue_window),
      'avgWaitMinutes', (
        select coalesce(round(avg(extract(epoch from (coalesce(serving_started_at, called_at) - joined_at)) / 60.0)::numeric, 1), 0)
        from queue_window
        where coalesce(serving_started_at, called_at) is not null
      ),
      'completedRevenue', null,
      'completedRevenueByCurrency', case
        when v_is_revenue_viewer then coalesce(
          (
            select jsonb_agg(
              jsonb_build_object('currency', r.currency, 'amount', r.amount)
              order by r.currency
            )
            from rev_by_currency r
          ),
          '[]'::jsonb
        )
        else null
      end
    ),
    'dailySeries', coalesce((
      select jsonb_agg(row_to_json(d) order by d.date)
      from (
        select
          local_date as date,
          count(*) filter (where status = 'completed') as completed,
          count(*) filter (where status = 'cancelled') as cancelled,
          count(*) filter (where status = 'no_show') as no_show,
          count(*) as total
        from apt_window
        group by local_date
      ) d
    ), '[]'::jsonb),
    'hourlyDistribution', coalesce((
      select jsonb_agg(row_to_json(h) order by h.hour)
      from (
        select local_hour as hour, count(*) as count
        from apt_window
        group by local_hour
      ) h
    ), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;

revoke all on function public.analytics_business_summary(uuid, date, date, uuid) from public, anon;
grant execute on function public.analytics_business_summary(uuid, date, date, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 12. Reschedule RPC: reap expired pending_payment holds before slot check
-- Preserves exact signature, return type, and service_role-only access.
-- ----------------------------------------------------------------------------
create or replace function public.reschedule_appointment(
  p_appointment_id uuid,
  p_new_start_at timestamptz,
  p_new_staff_id uuid default null
)
returns public.appointments
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_apt public.appointments%rowtype;
  v_business public.businesses%rowtype;
  v_service public.services%rowtype;
  v_target_staff_id uuid;
  v_new_end timestamptz;
  v_blocked_start timestamptz;
  v_blocked_end timestamptz;
  v_local_start timestamp;
  v_local_end timestamp;
  v_local_date date;
  v_dow smallint;
begin
  select * into v_apt
  from public.appointments a
  where a.id = p_appointment_id
  for update;

  if not found then
    raise exception 'Appointment not found' using errcode = 'P0002';
  end if;

  if v_apt.status not in ('pending', 'confirmed') then
    raise exception 'Only pending or confirmed appointments can be rescheduled' using errcode = '22023';
  end if;

  select * into v_business from public.businesses b where b.id = v_apt.business_id and b.status = 'active';
  if not found then
    raise exception 'Business not active' using errcode = 'P0002';
  end if;

  select * into v_service from public.services s where s.id = v_apt.service_id;

  v_target_staff_id := coalesce(p_new_staff_id, v_apt.staff_id);
  v_new_end := p_new_start_at + make_interval(mins => v_service.duration_minutes);
  v_blocked_start := p_new_start_at - make_interval(mins => v_service.buffer_before_minutes);
  v_blocked_end := v_new_end + make_interval(mins => v_service.buffer_after_minutes);

  v_local_start := p_new_start_at at time zone v_business.timezone;
  v_local_end := v_new_end at time zone v_business.timezone;
  v_local_date := v_local_start::date;
  v_dow := extract(dow from v_local_start)::smallint;

  perform pg_advisory_xact_lock(hashtext(v_target_staff_id::text || ':' || v_local_date::text));

  if v_local_end::date <> v_local_date then
    raise exception 'Appointment cannot cross midnight in business timezone' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.business_closures bc
    where bc.business_id = v_business.id and bc.closure_date = v_local_date
  ) then
    raise exception 'Business is closed on the selected date' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.business_hours bh
    where bh.business_id = v_business.id
      and bh.day_of_week = v_dow
      and bh.is_closed = false
      and v_local_start::time >= bh.open_time
      and v_local_end::time <= bh.close_time
  ) then
    raise exception 'Selected time falls outside business operating hours' using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.business_members bm
    join public.staff_services ss on ss.staff_id = bm.id and ss.business_id = bm.business_id
    join public.staff_schedules sc on sc.staff_id = bm.id and sc.business_id = bm.business_id
    where bm.id = v_target_staff_id
      and bm.business_id = v_business.id
      and bm.is_active = true
      and ss.service_id = v_apt.service_id
      and sc.day_of_week = v_dow
      and v_local_start::time >= sc.start_time
      and v_local_end::time <= sc.end_time
  ) then
    raise exception 'Staff member unavailable during selected shift' using errcode = '23P01';
  end if;

  if exists (
    select 1 from public.staff_time_off sto
    where sto.business_id = v_business.id
      and sto.staff_id = v_target_staff_id
      and tstzrange(sto.start_at, sto.end_at, '[)') && tstzrange(v_blocked_start, v_blocked_end, '[)')
  ) then
    raise exception 'Staff member has scheduled time off' using errcode = '23P01';
  end if;

  -- Reap expired pending_payment holds before checking appointments_no_staff_overlap
  with expired_rows as (
    select a.id
    from public.appointments a
    where a.business_id = v_business.id
      and a.status = 'pending_payment'
      and a.payment_expires_at is not null
      and a.payment_expires_at <= now()
    order by a.id
    for update skip locked
  ),
  upd_apts as (
    update public.appointments a
    set
      status = 'cancelled',
      cancellation_reason = 'Payment session expired',
      cancelled_at = now()
    from expired_rows er
    where a.id = er.id
    returning a.id
  ),
  locked_orders as (
    select po.id
    from public.payment_orders po
    join upd_apts ua on ua.id = po.appointment_id
    where po.status in ('creating_order', 'created')
    order by po.id
    for update
  )
  update public.payment_orders po
  set status = 'expired'
  from locked_orders lo
  where po.id = lo.id;

  update public.appointments
  set
    staff_id = v_target_staff_id,
    start_at = p_new_start_at,
    end_at = v_new_end,
    blocked_start_at = v_blocked_start,
    blocked_end_at = v_blocked_end
  where id = v_apt.id
  returning * into v_apt;

  insert into public.notification_outbox (idempotency_key, recipient_email, template_name, payload)
  values (
    'booking_rescheduled:' || v_apt.id::text || ':' || extract(epoch from now())::bigint::text,
    v_apt.customer_email,
    'booking_rescheduled',
    jsonb_build_object(
      'appointmentId', v_apt.id,
      'bookingCode', v_apt.booking_code,
      'businessName', v_business.name,
      'serviceName', v_apt.service_name_snapshot,
      'startAt', v_apt.start_at,
      'timezone', v_business.timezone
    )
  );

  return v_apt;
end;
$$;

revoke all on function public.reschedule_appointment(uuid, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.reschedule_appointment(uuid, timestamptz, uuid) to service_role;
