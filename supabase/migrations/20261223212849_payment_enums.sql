-- ============================================================================
-- SLOTWISE MIGRATION 12A (REVISED DRAFT v6): PAYMENT ENUMS + PREFLIGHT + VALIDATION
-- STATUS: DESIGN DRAFT ONLY — DO NOT APPLY OR MOVE TO supabase/migrations/ YET
--
-- Supersedes v5 (preserved intact in supabase/drafts/) by adding
-- 'refund_partially_processed' to public.payment_refund_status for partial
-- and multi-attempt refunds while keeping all v5 preflight/validation guarantees.
--
-- MUST execute and commit BEFORE Migration 12B (v5) so PostgreSQL (SQLSTATE 55P04)
-- allows referencing newly added enum values inside Migration 12B.
-- ============================================================================

do $$
declare
  v_public_ns oid := 'public'::regnamespace;
  v_apt_type_oid oid;
  v_apt_typtype text;
  v_has_pending boolean;
  v_apt_labels text[];
begin
  select t.oid, t.typtype::text
  into v_apt_type_oid, v_apt_typtype
  from pg_catalog.pg_type t
  where t.typnamespace = v_public_ns
    and t.typname = 'appointment_status';

  if v_apt_type_oid is null then
    raise exception 'Migration 12A preflight failed: required enum type public.appointment_status does not exist in schema public.';
  end if;

  if v_apt_typtype <> 'e' then
    raise exception 'Migration 12A preflight failed: public.appointment_status is not an enum type (typtype=%).',
      v_apt_typtype;
  end if;

  select
    coalesce(bool_or(e.enumlabel = 'pending'), false),
    coalesce(array_agg(e.enumlabel::text order by e.enumsortorder asc), array[]::text[])
  into v_has_pending, v_apt_labels
  from pg_catalog.pg_enum e
  where e.enumtypid = v_apt_type_oid;

  if not v_has_pending then
    raise exception 'Migration 12A preflight failed: public.appointment_status is missing required anchor label ''pending'' (found labels: %).',
      v_apt_labels;
  end if;
end
$$;

alter type public.appointment_status
  add value if not exists 'pending_payment' before 'pending';

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_type
    where typname = 'payment_provider'
      and typnamespace = 'public'::regnamespace
  ) then
    create type public.payment_provider as enum ('razorpay');
  end if;

  if not exists (
    select 1 from pg_catalog.pg_type
    where typname = 'payment_connection_status'
      and typnamespace = 'public'::regnamespace
  ) then
    create type public.payment_connection_status as enum (
      'disconnected',
      'connected',
      'revoked',
      'error'
    );
  end if;

  if not exists (
    select 1 from pg_catalog.pg_type
    where typname = 'payment_order_status'
      and typnamespace = 'public'::regnamespace
  ) then
    create type public.payment_order_status as enum (
      'creating_order',
      'created',
      'captured',
      'failed',
      'expired',
      'amount_mismatch',
      'late_payment_refund_required',
      'cancelled'
    );
  end if;

  if not exists (
    select 1 from pg_catalog.pg_type
    where typname = 'payment_refund_status'
      and typnamespace = 'public'::regnamespace
  ) then
    create type public.payment_refund_status as enum (
      'none',
      'refund_required',
      'refund_requested',
      'refund_pending',
      'refund_partially_processed',
      'refund_processed',
      'refund_failed'
    );
  end if;

  if not exists (
    select 1 from pg_catalog.pg_type
    where typname = 'webhook_processing_status'
      and typnamespace = 'public'::regnamespace
  ) then
    create type public.webhook_processing_status as enum (
      'received',
      'processing',
      'processed',
      'ignored',
      'failed'
    );
  end if;
end
$$;

do $$
declare
  v_public_ns oid := 'public'::regnamespace;
  v_apt_type_oid oid;
  v_apt_typtype text;
  v_apt_labels text[];
  v_pending_payment_order real;
  v_pending_order real;
  v_spec record;
  v_type_oid oid;
  v_typtype text;
  v_actual_labels text[];
begin
  select t.oid, t.typtype::text
  into v_apt_type_oid, v_apt_typtype
  from pg_catalog.pg_type t
  where t.typnamespace = v_public_ns
    and t.typname = 'appointment_status';

  if v_apt_type_oid is null then
    raise exception 'Migration 12A validation failed: required enum type public.appointment_status does not exist.';
  end if;

  if v_apt_typtype <> 'e' then
    raise exception 'Migration 12A validation failed: public.appointment_status is not an enum type (typtype=%).',
      v_apt_typtype;
  end if;

  select
    coalesce(array_agg(e.enumlabel::text order by e.enumsortorder asc), array[]::text[]),
    max(case when e.enumlabel = 'pending_payment' then e.enumsortorder end),
    max(case when e.enumlabel = 'pending' then e.enumsortorder end)
  into v_apt_labels, v_pending_payment_order, v_pending_order
  from pg_catalog.pg_enum e
  where e.enumtypid = v_apt_type_oid;

  if v_pending_payment_order is null or v_pending_order is null or not (v_pending_payment_order < v_pending_order) then
    raise exception 'Migration 12A validation failed: in public.appointment_status, ''pending_payment'' must sort strictly before ''pending'' (actual: %).',
      v_apt_labels;
  end if;

  for v_spec in
    select enum_name, expected_labels
    from (
      values
        ('payment_provider'::text, array['razorpay']::text[]),
        ('payment_connection_status'::text, array['disconnected', 'connected', 'revoked', 'error']::text[]),
        ('payment_order_status'::text, array['creating_order', 'created', 'captured', 'failed', 'expired', 'amount_mismatch', 'late_payment_refund_required', 'cancelled']::text[]),
        ('payment_refund_status'::text, array['none', 'refund_required', 'refund_requested', 'refund_pending', 'refund_partially_processed', 'refund_processed', 'refund_failed']::text[]),
        ('webhook_processing_status'::text, array['received', 'processing', 'processed', 'ignored', 'failed']::text[])
    ) as expected_specs(enum_name, expected_labels)
  loop
    select t.oid, t.typtype::text
    into v_type_oid, v_typtype
    from pg_catalog.pg_type t
    where t.typnamespace = v_public_ns
      and t.typname = v_spec.enum_name;

    if v_type_oid is null or v_typtype <> 'e' then
      raise exception 'Migration 12A validation failed: enum public.% missing or invalid.', v_spec.enum_name;
    end if;

    select coalesce(array_agg(e.enumlabel::text order by e.enumsortorder asc), array[]::text[])
    into v_actual_labels
    from pg_catalog.pg_enum e
    where e.enumtypid = v_type_oid;

    if v_actual_labels is distinct from v_spec.expected_labels then
      raise exception 'Migration 12A validation failed: public.% mismatch. Expected %, found %.',
        v_spec.enum_name, v_spec.expected_labels, v_actual_labels;
    end if;
  end loop;
end
$$;
