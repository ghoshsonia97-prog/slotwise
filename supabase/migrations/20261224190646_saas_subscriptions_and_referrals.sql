-- ============================================================================
-- Migration: SaaS Subscriptions, Trials, Plans, Separate SaaS Billing,
--            Storefront Customization & Business Referrals
--
-- Safety guarantees:
--   - Forward-only, non-destructive DDL for existing staging data.
--   - SaaS billing tables (subscription_*) are strictly isolated from
--     customer-to-business booking payments (payment_orders / payment_webhook_events).
--   - Trial eligibility is enforced per owner_id via advisory lock + PK table.
--   - Existing appointments and customer data are never deleted/cancelled on expiry.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. SaaS Enum Types
-- ----------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1
    from pg_type t
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'subscription_billing_interval'
  ) then
    create type public.subscription_billing_interval as enum ('monthly', 'annual');
  end if;

  if not exists (
    select 1
    from pg_type t
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'subscription_status'
  ) then
    create type public.subscription_status as enum (
      'trialing',
      'active',
      'past_due',
      'cancelled',
      'expired',
      'incomplete'
    );
  end if;

  if not exists (
    select 1
    from pg_type t
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'subscription_invoice_status'
  ) then
    create type public.subscription_invoice_status as enum (
      'draft',
      'open',
      'paid',
      'void',
      'uncollectible'
    );
  end if;

  if not exists (
    select 1
    from pg_type t
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'referral_conversion_status'
  ) then
    create type public.referral_conversion_status as enum (
      'registered',
      'activated',
      'converted_paid'
    );
  end if;

  if not exists (
    select 1
    from pg_type t
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'storefront_layout_mode'
  ) then
    create type public.storefront_layout_mode as enum ('classic', 'compact');
  end if;
end
$$;

-- ----------------------------------------------------------------------------
-- 2. Safe Storefront Customization on Businesses & Public Projections
-- ----------------------------------------------------------------------------
alter table public.businesses
  add column if not exists brand_color text,
  add column if not exists storefront_tagline text,
  add column if not exists storefront_layout public.storefront_layout_mode not null default 'classic';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'businesses_brand_color_hex_chk'
      and conrelid = 'public.businesses'::regclass
  ) then
    alter table public.businesses
      add constraint businesses_brand_color_hex_chk
      check (brand_color is null or brand_color ~ '^#[0-9A-Fa-f]{6}$');
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'businesses_storefront_tagline_len_chk'
      and conrelid = 'public.businesses'::regclass
  ) then
    alter table public.businesses
      add constraint businesses_storefront_tagline_len_chk
      check (storefront_tagline is null or char_length(trim(storefront_tagline)) <= 120);
  end if;
end
$$;

alter table public.business_public_profiles
  add column if not exists brand_color text,
  add column if not exists storefront_tagline text,
  add column if not exists storefront_layout public.storefront_layout_mode not null default 'classic';

create or replace function private.sync_business_public_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    delete from public.business_public_profiles where id = old.id;
    return old;
  end if;

  if new.status = 'active'::public.business_status then
    insert into public.business_public_profiles (
      id,
      category_id,
      name,
      slug,
      description,
      phone,
      email,
      address_line1,
      city,
      state,
      postal_code,
      country,
      timezone,
      logo_url,
      slot_interval_minutes,
      min_booking_notice_minutes,
      max_booking_advance_days,
      cancellation_cutoff_minutes,
      checkin_window_before_minutes,
      checkin_grace_after_minutes,
      walk_in_queue_enabled,
      prioritize_checked_in_appointments,
      require_account_for_booking,
      cover_image_url,
      auto_confirm_bookings,
      brand_color,
      storefront_tagline,
      storefront_layout
    )
    values (
      new.id,
      new.category_id,
      new.name,
      new.slug,
      new.description,
      new.phone,
      new.email,
      new.address_line1,
      new.city,
      new.state,
      new.postal_code,
      new.country,
      new.timezone,
      new.logo_url,
      new.slot_interval_minutes,
      new.min_booking_notice_minutes,
      new.max_booking_advance_days,
      new.cancellation_cutoff_minutes,
      new.checkin_window_before_minutes,
      new.checkin_grace_after_minutes,
      new.walk_in_queue_enabled,
      new.prioritize_checked_in_appointments,
      new.require_account_for_booking,
      new.cover_image_url,
      new.auto_confirm_bookings,
      new.brand_color,
      new.storefront_tagline,
      new.storefront_layout
    )
    on conflict (id) do update
    set
      category_id = excluded.category_id,
      name = excluded.name,
      slug = excluded.slug,
      description = excluded.description,
      phone = excluded.phone,
      email = excluded.email,
      address_line1 = excluded.address_line1,
      city = excluded.city,
      state = excluded.state,
      postal_code = excluded.postal_code,
      country = excluded.country,
      timezone = excluded.timezone,
      logo_url = excluded.logo_url,
      slot_interval_minutes = excluded.slot_interval_minutes,
      min_booking_notice_minutes = excluded.min_booking_notice_minutes,
      max_booking_advance_days = excluded.max_booking_advance_days,
      cancellation_cutoff_minutes = excluded.cancellation_cutoff_minutes,
      checkin_window_before_minutes = excluded.checkin_window_before_minutes,
      checkin_grace_after_minutes = excluded.checkin_grace_after_minutes,
      walk_in_queue_enabled = excluded.walk_in_queue_enabled,
      prioritize_checked_in_appointments = excluded.prioritize_checked_in_appointments,
      require_account_for_booking = excluded.require_account_for_booking,
      cover_image_url = excluded.cover_image_url,
      auto_confirm_bookings = excluded.auto_confirm_bookings,
      brand_color = excluded.brand_color,
      storefront_tagline = excluded.storefront_tagline,
      storefront_layout = excluded.storefront_layout;
  else
    delete from public.business_public_profiles where id = new.id;
  end if;

  return new;
end;
$$;

revoke all on function private.sync_business_public_profile() from public, anon, authenticated, service_role;

update public.business_public_profiles bp
set
  brand_color = b.brand_color,
  storefront_tagline = b.storefront_tagline,
  storefront_layout = b.storefront_layout
from public.businesses b
where b.id = bp.id;

create or replace view public.public_businesses
with (security_invoker = true)
as
select
  id,
  category_id,
  name,
  slug,
  description,
  phone,
  email,
  address_line1,
  city,
  state,
  postal_code,
  country,
  timezone,
  logo_url,
  slot_interval_minutes,
  min_booking_notice_minutes,
  max_booking_advance_days,
  cancellation_cutoff_minutes,
  checkin_window_before_minutes,
  checkin_grace_after_minutes,
  walk_in_queue_enabled,
  prioritize_checked_in_appointments,
  require_account_for_booking,
  cover_image_url,
  auto_confirm_bookings,
  brand_color,
  storefront_tagline,
  storefront_layout
from public.business_public_profiles;

grant select on public.public_businesses to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Platform Billing & Trial Settings (Single-Row Non-Secret SaaS Config)
-- ----------------------------------------------------------------------------
create table if not exists public.platform_billing_settings (
  id boolean primary key default true check (id = true),
  default_trial_days integer not null default 14 check (default_trial_days between 1 and 90),
  grace_period_days integer not null default 3 check (grace_period_days between 0 and 30),
  enforce_plan_limits boolean not null default false,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.platform_billing_settings enable row level security;

revoke all on table public.platform_billing_settings from public, anon, authenticated;
grant select on table public.platform_billing_settings to anon, authenticated;
grant select, insert, update, delete on table public.platform_billing_settings to service_role;

drop policy if exists platform_billing_settings_select_public on public.platform_billing_settings;
create policy platform_billing_settings_select_public
  on public.platform_billing_settings for select
  to anon, authenticated
  using (true);

drop trigger if exists platform_billing_settings_set_updated_at on public.platform_billing_settings;
create trigger platform_billing_settings_set_updated_at
  before update on public.platform_billing_settings
  for each row execute function private.set_updated_at();

insert into public.platform_billing_settings (id, default_trial_days, grace_period_days, enforce_plan_limits)
values (true, 14, 3, false)
on conflict (id) do nothing;

-- ----------------------------------------------------------------------------
-- 4. Subscription Plans (Configurable from Platform Admin Dashboard)
-- ----------------------------------------------------------------------------
create table if not exists public.subscription_plans (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z][a-z0-9_]{1,40}$'),
  name text not null,
  description text not null,
  monthly_price_subunits bigint not null check (monthly_price_subunits >= 0),
  annual_price_subunits bigint not null check (annual_price_subunits >= 0),
  currency text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  is_public boolean not null default true,
  is_active boolean not null default true,
  is_custom_starting_at boolean not null default false,
  sort_order integer not null default 0,
  features jsonb not null default '[]'::jsonb,
  entitlements jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists subscription_plans_public_sort_idx
  on public.subscription_plans (is_active, is_public, sort_order);

alter table public.subscription_plans enable row level security;

revoke all on table public.subscription_plans from public, anon, authenticated;
grant select on table public.subscription_plans to anon, authenticated;
grant select, insert, update, delete on table public.subscription_plans to service_role;

drop policy if exists subscription_plans_select_authorized on public.subscription_plans;
create policy subscription_plans_select_authorized
  on public.subscription_plans for select
  to anon, authenticated
  using (
    (is_active = true and is_public = true)
    or (select private.is_platform_admin())
  );

drop trigger if exists subscription_plans_set_updated_at on public.subscription_plans;
create trigger subscription_plans_set_updated_at
  before update on public.subscription_plans
  for each row execute function private.set_updated_at();

insert into public.subscription_plans (
  slug, name, description, monthly_price_subunits, annual_price_subunits, currency,
  is_public, is_active, is_custom_starting_at, sort_order, features, entitlements
)
values
  (
    'starter',
    'Starter',
    'Essential scheduling for solo practitioners and newly launching businesses.',
    0,
    0,
    'INR',
    true,
    true,
    false,
    1,
    '[
      "One verified business storefront (/b/your-slug)",
      "Up to 50 appointments per month",
      "Basic appointment and customer management",
      "Standard booking activity dashboard",
      "1 owner/staff calendar"
    ]'::jsonb,
    '{
      "max_monthly_appointments": 50,
      "max_staff_members": 1,
      "analytics_tier": "basic",
      "custom_branding": false,
      "automated_reminders": false,
      "priority_support": false
    }'::jsonb
  ),
  (
    'professional',
    'Professional',
    'Complete daily operations, reminders, and performance tracking for growing teams.',
    49900,
    499000,
    'INR',
    true,
    true,
    false,
    2,
    '[
      "Everything in Starter",
      "Unlimited appointments (fair-use scheduling)",
      "Up to 3 team calendars with role access",
      "Automated email reminders (24h & 1h where configured)",
      "Business performance & customer repeat insights",
      "Storefront accent color and tagline customization"
    ]'::jsonb,
    '{
      "max_monthly_appointments": null,
      "max_staff_members": 3,
      "analytics_tier": "standard",
      "custom_branding": true,
      "automated_reminders": true,
      "priority_support": false
    }'::jsonb
  ),
  (
    'business_plus',
    'Business Plus',
    'Multi-staff scheduling, revenue analytics, and enhanced storefront customization.',
    99900,
    999000,
    'INR',
    true,
    true,
    false,
    3,
    '[
      "Everything in Professional",
      "Up to 15 staff members & multi-staff calendars",
      "Advanced revenue & service popularity analytics",
      "Enhanced booking-page layout and brand customization",
      "Customer insights & retention tracking",
      "Priority onboarding & support"
    ]'::jsonb,
    '{
      "max_monthly_appointments": null,
      "max_staff_members": 15,
      "analytics_tier": "advanced",
      "custom_branding": true,
      "automated_reminders": true,
      "priority_support": true
    }'::jsonb
  ),
  (
    'custom',
    'Custom',
    'Tailored deployments for multi-desk clinics, franchises, and larger service teams.',
    199900,
    1999000,
    'INR',
    true,
    true,
    true,
    4,
    '[
      "Everything in Business Plus",
      "Custom staff & booking allowances",
      "Tailored workflow & queue configuration",
      "Dedicated onboarding & priority support"
    ]'::jsonb,
    '{
      "max_monthly_appointments": null,
      "max_staff_members": null,
      "analytics_tier": "custom",
      "custom_branding": true,
      "automated_reminders": true,
      "priority_support": true
    }'::jsonb
  )
on conflict (slug) do nothing;

-- ----------------------------------------------------------------------------
-- 5. Business Subscriptions & Per-Owner Free Trial Ledger
-- ----------------------------------------------------------------------------
create table if not exists public.business_subscriptions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null unique references public.businesses(id) on delete cascade,
  owner_id uuid not null references public.profiles(id) on delete restrict,
  plan_id uuid not null references public.subscription_plans(id) on delete restrict,
  pending_plan_id uuid references public.subscription_plans(id) on delete set null,
  billing_interval public.subscription_billing_interval not null default 'monthly',
  status public.subscription_status not null default 'active',
  trial_starts_at timestamptz,
  trial_ends_at timestamptz,
  current_period_start timestamptz,
  current_period_end timestamptz,
  grace_ends_at timestamptz,
  cancel_at_period_end boolean not null default false,
  cancelled_at timestamptz,
  expired_at timestamptz,
  provider text check (provider is null or provider in ('razorpay', 'manual_admin')),
  provider_subscription_id text,
  admin_notes text,
  last_override_by uuid references public.profiles(id) on delete set null,
  last_override_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint business_subscriptions_trial_window_chk
    check (trial_ends_at is null or trial_starts_at is null or trial_ends_at >= trial_starts_at),
  constraint business_subscriptions_period_window_chk
    check (current_period_end is null or current_period_start is null or current_period_end >= current_period_start)
);

create index if not exists business_subscriptions_status_idx
  on public.business_subscriptions (status, trial_ends_at, current_period_end);

create index if not exists business_subscriptions_owner_idx
  on public.business_subscriptions (owner_id, status);

create index if not exists business_subscriptions_plan_idx
  on public.business_subscriptions (plan_id);

alter table public.business_subscriptions enable row level security;

revoke all on table public.business_subscriptions from public, anon, authenticated;
grant select on table public.business_subscriptions to authenticated;
grant select, insert, update, delete on table public.business_subscriptions to service_role;

drop policy if exists business_subscriptions_select_authorized on public.business_subscriptions;
create policy business_subscriptions_select_authorized
  on public.business_subscriptions for select
  to authenticated
  using (
    (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

drop trigger if exists business_subscriptions_set_updated_at on public.business_subscriptions;
create trigger business_subscriptions_set_updated_at
  before update on public.business_subscriptions
  for each row execute function private.set_updated_at();

create table if not exists public.owner_trial_history (
  owner_id uuid primary key references public.profiles(id) on delete cascade,
  first_trial_business_id uuid references public.businesses(id) on delete set null,
  trial_plan_slug text not null,
  trial_started_at timestamptz not null default now(),
  trial_ends_at timestamptz not null,
  created_at timestamptz not null default now()
);

alter table public.owner_trial_history enable row level security;

revoke all on table public.owner_trial_history from public, anon, authenticated;
grant select on table public.owner_trial_history to authenticated;
grant select, insert, update, delete on table public.owner_trial_history to service_role;

drop policy if exists owner_trial_history_select_authorized on public.owner_trial_history;
create policy owner_trial_history_select_authorized
  on public.owner_trial_history for select
  to authenticated
  using (
    owner_id = (select auth.uid())
    or (select private.is_platform_admin())
  );

-- Backfill existing businesses safely with Starter (active) if they have no subscription row
insert into public.business_subscriptions (business_id, owner_id, plan_id, billing_interval, status)
select
  b.id,
  b.owner_id,
  p.id,
  'monthly'::public.subscription_billing_interval,
  'active'::public.subscription_status
from public.businesses b
cross join lateral (
  select sp.id
  from public.subscription_plans sp
  where sp.slug = 'starter'
  limit 1
) p
on conflict (business_id) do nothing;

-- Auto-provision a Starter (active) subscription whenever a new business is inserted
create or replace function private.provision_starter_subscription()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_starter_id uuid;
begin
  select sp.id into v_starter_id
  from public.subscription_plans sp
  where sp.slug = 'starter'
  limit 1;

  if v_starter_id is not null then
    insert into public.business_subscriptions (
      business_id, owner_id, plan_id, billing_interval, status
    )
    values (
      new.id,
      new.owner_id,
      v_starter_id,
      'monthly'::public.subscription_billing_interval,
      'active'::public.subscription_status
    )
    on conflict (business_id) do nothing;
  end if;

  return new;
end;
$$;

revoke all on function private.provision_starter_subscription() from public, anon, authenticated, service_role;

drop trigger if exists businesses_provision_starter_subscription on public.businesses;
create trigger businesses_provision_starter_subscription
  after insert on public.businesses
  for each row execute function private.provision_starter_subscription();

-- ----------------------------------------------------------------------------
-- 6. Separate SaaS Subscription Invoices, Payment Attempts & Webhooks
--    (Strictly isolated from customer appointment payment_orders!)
-- ----------------------------------------------------------------------------
create table if not exists public.subscription_invoices (
  id uuid primary key default gen_random_uuid(),
  invoice_number text not null unique,
  business_id uuid not null references public.businesses(id) on delete cascade,
  subscription_id uuid not null references public.business_subscriptions(id) on delete cascade,
  plan_id uuid not null references public.subscription_plans(id) on delete restrict,
  billing_interval public.subscription_billing_interval not null,
  amount_subunits bigint not null check (amount_subunits >= 0),
  currency text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  status public.subscription_invoice_status not null default 'open',
  issued_at timestamptz not null default now(),
  paid_at timestamptz,
  period_start timestamptz,
  period_end timestamptz,
  provider_invoice_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists subscription_invoices_business_idx
  on public.subscription_invoices (business_id, issued_at desc);

create index if not exists subscription_invoices_status_idx
  on public.subscription_invoices (status, paid_at desc);

alter table public.subscription_invoices enable row level security;

revoke all on table public.subscription_invoices from public, anon, authenticated;
grant select on table public.subscription_invoices to authenticated;
grant select, insert, update, delete on table public.subscription_invoices to service_role;

drop policy if exists subscription_invoices_select_authorized on public.subscription_invoices;
create policy subscription_invoices_select_authorized
  on public.subscription_invoices for select
  to authenticated
  using (
    (select private.is_business_owner(business_id))
    or (select private.is_platform_admin())
  );

drop trigger if exists subscription_invoices_set_updated_at on public.subscription_invoices;
create trigger subscription_invoices_set_updated_at
  before update on public.subscription_invoices
  for each row execute function private.set_updated_at();

create table if not exists public.subscription_payment_attempts (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.subscription_invoices(id) on delete cascade,
  business_id uuid not null references public.businesses(id) on delete cascade,
  provider text not null default 'razorpay' check (provider in ('razorpay', 'manual_admin')),
  provider_order_id text unique,
  provider_payment_id text unique,
  idempotency_key text not null unique,
  amount_subunits bigint not null check (amount_subunits > 0),
  currency text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  status text not null check (status in ('initiated', 'pending', 'captured', 'failed', 'refunded')),
  failure_reason text,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists subscription_payment_attempts_business_idx
  on public.subscription_payment_attempts (business_id, created_at desc);

alter table public.subscription_payment_attempts enable row level security;

revoke all on table public.subscription_payment_attempts from public, anon, authenticated;
grant select on table public.subscription_payment_attempts to authenticated;
grant select, insert, update, delete on table public.subscription_payment_attempts to service_role;

drop policy if exists subscription_payment_attempts_select_authorized on public.subscription_payment_attempts;
create policy subscription_payment_attempts_select_authorized
  on public.subscription_payment_attempts for select
  to authenticated
  using (
    (select private.is_business_owner(business_id))
    or (select private.is_platform_admin())
  );

drop trigger if exists subscription_payment_attempts_set_updated_at on public.subscription_payment_attempts;
create trigger subscription_payment_attempts_set_updated_at
  before update on public.subscription_payment_attempts
  for each row execute function private.set_updated_at();

create table if not exists public.subscription_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'razorpay',
  event_id text not null unique,
  event_type text not null,
  payload_sha256 text not null,
  processing_status public.webhook_processing_status not null default 'received',
  attempt_count integer not null default 1,
  error_message text,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

create index if not exists subscription_webhook_events_retry_idx
  on public.subscription_webhook_events (processing_status, received_at)
  where processing_status in ('received', 'processing', 'failed');

alter table public.subscription_webhook_events enable row level security;

revoke all on table public.subscription_webhook_events from public, anon, authenticated;
grant select, insert, update, delete on table public.subscription_webhook_events to service_role;

-- ----------------------------------------------------------------------------
-- 7. Business Referral Infrastructure (Attribution Without Auto-Payouts)
-- ----------------------------------------------------------------------------
create table if not exists public.business_referrals (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null unique references public.businesses(id) on delete cascade,
  referral_code text not null unique check (referral_code ~ '^[A-Z0-9]{6,20}$'),
  created_by uuid not null references public.profiles(id) on delete restrict,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.business_referrals enable row level security;

revoke all on table public.business_referrals from public, anon, authenticated;
grant select on table public.business_referrals to authenticated;
grant select, insert, update, delete on table public.business_referrals to service_role;

drop policy if exists business_referrals_select_authorized on public.business_referrals;
create policy business_referrals_select_authorized
  on public.business_referrals for select
  to authenticated
  using (
    (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

drop trigger if exists business_referrals_set_updated_at on public.business_referrals;
create trigger business_referrals_set_updated_at
  before update on public.business_referrals
  for each row execute function private.set_updated_at();

create table if not exists public.referral_conversions (
  id uuid primary key default gen_random_uuid(),
  referrer_business_id uuid not null references public.businesses(id) on delete cascade,
  referred_business_id uuid not null unique references public.businesses(id) on delete cascade,
  referred_owner_id uuid not null references public.profiles(id) on delete restrict,
  referral_code text not null,
  status public.referral_conversion_status not null default 'registered',
  activated_at timestamptz,
  converted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint referral_conversions_no_self_business_chk
    check (referrer_business_id <> referred_business_id)
);

create index if not exists referral_conversions_referrer_idx
  on public.referral_conversions (referrer_business_id, status, created_at desc);

alter table public.referral_conversions enable row level security;

revoke all on table public.referral_conversions from public, anon, authenticated;
grant select on table public.referral_conversions to authenticated;
grant select, insert, update, delete on table public.referral_conversions to service_role;

drop policy if exists referral_conversions_select_authorized on public.referral_conversions;
create policy referral_conversions_select_authorized
  on public.referral_conversions for select
  to authenticated
  using (
    (select private.is_business_member(referrer_business_id))
    or (select private.is_business_member(referred_business_id))
    or (select private.is_platform_admin())
  );

drop trigger if exists referral_conversions_set_updated_at on public.referral_conversions;
create trigger referral_conversions_set_updated_at
  before update on public.referral_conversions
  for each row execute function private.set_updated_at();

-- ----------------------------------------------------------------------------
-- 8. Server-Side Trial, Expiration & SaaS Webhook RPCs (service_role only)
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

  if found and v_sub.status in ('trialing', 'past_due') then
    return query select false, 'already_in_trial_or_grace'::text, v_sub.id, v_sub.trial_ends_at;
    return;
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

create or replace function public.expire_business_trials_and_subscriptions(
  p_limit integer default 200
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_starter_id uuid;
  v_count integer := 0;
  v_step integer := 0;
begin
  -- Never deletes or cancels any appointment or customer records.
  select sp.id into v_starter_id
  from public.subscription_plans sp
  where sp.slug = 'starter'
  limit 1;

  with due_trials as (
    select bs.id
    from public.business_subscriptions bs
    where bs.status = 'trialing'::public.subscription_status
      and bs.trial_ends_at is not null
      and bs.trial_ends_at <= now()
    order by bs.id
    limit greatest(1, least(coalesce(p_limit, 200), 1000))
    for update skip locked
  )
  update public.business_subscriptions bs
  set
    status = 'expired'::public.subscription_status,
    expired_at = coalesce(bs.expired_at, now()),
    plan_id = coalesce(v_starter_id, bs.plan_id)
  from due_trials dt
  where bs.id = dt.id;

  get diagnostics v_step = row_count;
  v_count := v_count + v_step;

  with due_cancellations as (
    select bs.id
    from public.business_subscriptions bs
    where bs.status in ('active'::public.subscription_status, 'cancelled'::public.subscription_status)
      and bs.cancel_at_period_end = true
      and bs.current_period_end is not null
      and bs.current_period_end <= now()
    order by bs.id
    limit greatest(1, least(coalesce(p_limit, 200), 1000))
    for update skip locked
  )
  update public.business_subscriptions bs
  set
    status = 'expired'::public.subscription_status,
    expired_at = coalesce(bs.expired_at, now()),
    plan_id = coalesce(v_starter_id, bs.plan_id),
    cancel_at_period_end = false
  from due_cancellations dc
  where bs.id = dc.id;

  get diagnostics v_step = row_count;
  v_count := v_count + v_step;

  with due_grace as (
    select bs.id
    from public.business_subscriptions bs
    where bs.status = 'past_due'::public.subscription_status
      and bs.grace_ends_at is not null
      and bs.grace_ends_at <= now()
    order by bs.id
    limit greatest(1, least(coalesce(p_limit, 200), 1000))
    for update skip locked
  )
  update public.business_subscriptions bs
  set
    status = 'expired'::public.subscription_status,
    expired_at = coalesce(bs.expired_at, now()),
    plan_id = coalesce(v_starter_id, bs.plan_id)
  from due_grace dg
  where bs.id = dg.id;

  get diagnostics v_step = row_count;
  v_count := v_count + v_step;

  return v_count;
end;
$$;

revoke all on function public.expire_business_trials_and_subscriptions(integer) from public, anon, authenticated;
grant execute on function public.expire_business_trials_and_subscriptions(integer) to service_role;

create or replace function public.begin_subscription_webhook_event(
  p_event_id text,
  p_event_type text,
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
  v_clean_type text;
  v_clean_sha text;
  v_existing public.subscription_webhook_events%rowtype;
begin
  v_clean_event_id := nullif(trim(coalesce(p_event_id, '')), '');
  v_clean_type := nullif(trim(coalesce(p_event_type, '')), '');
  v_clean_sha := nullif(trim(coalesce(p_payload_sha256, '')), '');

  if v_clean_event_id is null or v_clean_type is null or v_clean_sha is null then
    raise exception 'INVALID_INPUT: Subscription webhook event ID, type, and payload digest are required'
      using errcode = '22023';
  end if;

  insert into public.subscription_webhook_events (
    event_id, event_type, payload_sha256, processing_status
  )
  values (
    v_clean_event_id, v_clean_type, v_clean_sha, 'processing'::public.webhook_processing_status
  )
  on conflict (event_id) do nothing
  returning * into v_existing;

  if found then
    return query select true, v_existing.id, v_existing.processing_status, 'claimed'::text;
    return;
  end if;

  select * into v_existing
  from public.subscription_webhook_events swe
  where swe.event_id = v_clean_event_id
  for update;

  if v_existing.payload_sha256 <> v_clean_sha then
    raise exception 'SUBSCRIPTION_WEBHOOK_DIGEST_MISMATCH' using errcode = '23505';
  end if;

  if v_existing.processing_status in ('processed', 'ignored') then
    return query select false, v_existing.id, v_existing.processing_status, 'already_completed'::text;
    return;
  end if;

  if v_existing.processing_status = 'processing' then
    return query select false, v_existing.id, v_existing.processing_status, 'in_flight'::text;
    return;
  end if;

  update public.subscription_webhook_events swe
  set
    processing_status = 'processing'::public.webhook_processing_status,
    attempt_count = swe.attempt_count + 1,
    error_message = null
  where swe.id = v_existing.id
  returning * into v_existing;

  return query select true, v_existing.id, v_existing.processing_status, 'retried'::text;
end;
$$;

revoke all on function public.begin_subscription_webhook_event(text, text, text) from public, anon, authenticated;
grant execute on function public.begin_subscription_webhook_event(text, text, text) to service_role;

create or replace function public.complete_subscription_webhook_event(
  p_webhook_event_id uuid,
  p_status public.webhook_processing_status,
  p_error_message text default null
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.subscription_webhook_events swe
  set
    processing_status = p_status,
    error_message = nullif(left(trim(coalesce(p_error_message, '')), 500), ''),
    processed_at = case
      when p_status in ('processed', 'ignored') then now()
      else swe.processed_at
    end
  where swe.id = p_webhook_event_id;
end;
$$;

revoke all on function public.complete_subscription_webhook_event(uuid, public.webhook_processing_status, text) from public, anon, authenticated;
grant execute on function public.complete_subscription_webhook_event(uuid, public.webhook_processing_status, text) to service_role;
