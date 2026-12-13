# Database Schema & Security Design: Slotwise

**Database Engine:** PostgreSQL 15+ (Supabase)  
**Schemas:**
- `public` — Exposed application tables & `security_invoker` views (100% protected by RLS)
- `private` — Non-exposed internal helper functions for RLS evaluation (excluded from PostgREST Data API)

---

## 1. Schema Conventions & Supabase Security Standards

1. **Data Types:**
   - Timestamps always use `timestamptz` (UTC stored, formatted per business IANA timezone).
   - Monetary values use `numeric(10, 2)` + ISO 4217 `currency` text (`USD`, `INR`, etc.).
   - Strings use `text` with `CHECK` constraints rather than arbitrary `varchar(n)`.
   - High-volume internal logs/outbox/events use `bigint generated always as identity`; user/tenant entities use `uuid` (`gen_random_uuid()`, or `uuidv7()` if `pg_uuidv7` is enabled) to avoid sequential ID enumeration in URLs.
2. **Row Level Security (RLS) Rules:**
   - Every table in `public` has `ENABLE ROW LEVEL SECURITY`.
   - Never use deprecated `auth.role()`. Every policy specifies `TO authenticated` or `TO anon`.
   - Every `(select auth.uid())` and `(select auth.jwt())` call is wrapped in a scalar subquery so PostgreSQL caches it once per query (`InitPlan`) instead of re-evaluating per row.
   - Never read `user_metadata` in RLS policies; Platform Admin checks read `app_metadata` (`((select auth.jwt()) -> 'app_metadata' ->> 'platform_role') = 'admin'`).
   - All `UPDATE` policies include both `USING` and `WITH CHECK`, and every updatable table has an explicit `SELECT` policy.
   - All views use `WITH (security_invoker = true)`.
   - No `SECURITY DEFINER` functions are placed in `public`. Multi-tenant membership checks live in the non-exposed `private` schema with `SET search_path = ''`, explicit `(select auth.uid())`, and `EXECUTE` granted only to `authenticated` (revoked from `PUBLIC` and `anon`).
3. **Foreign Key Indexing:** Every foreign key column has an explicit B-tree index to prevent slow joins, cascade lock contention, and RLS bottlenecks.

---

## 2. Extensions & Custom Types

```sql
create extension if not exists btree_gist;
create extension if not exists pgcrypto;

-- Status & Role Enums (or CHECK constraints; enums shown for strict clarity)
create type public.business_status as enum ('pending_verification', 'active', 'suspended', 'archived');
create type public.member_role as enum ('owner', 'staff');
create type public.invite_status as enum ('pending', 'accepted', 'revoked', 'expired');
create type public.service_mode as enum ('appointment_only', 'queue_only', 'both');
create type public.appointment_status as enum (
  'pending',
  'confirmed',
  'checked_in',
  'in_progress',
  'completed',
  'cancelled',
  'no_show'
);
create type public.queue_session_status as enum ('open', 'paused', 'closed');
create type public.queue_ticket_status as enum (
  'waiting',
  'called',
  'serving',
  'completed',
  'skipped',
  'no_show',
  'cancelled'
);
create type public.queue_source as enum ('walk_in_qr', 'walk_in_online', 'walk_in_desk', 'appointment_checkin');
create type public.notification_channel as enum ('in_app', 'email');
create type public.outbox_status as enum ('pending', 'processing', 'sent', 'failed');
```

---

## 3. Entity Relationship Overview

```
auth.users (Supabase Auth)
   | 1:1
   v
profiles
   |
   +---< business_members >--- businesses ---< business_hours
   |          |                    |     \---< business_closures
   |          |                    |     \---< staff_invites
   |          v                    v
   |    staff_schedules       services
   |    staff_time_off           |
   |          \----< staff_services >----/
   |
   +---< appointments (customer_id, staff_id, service_id, business_id)
   |          | 0..1
   |          v
   +---< queue_tickets >--- queue_sessions (business_id, session_date)
   |
   +---< notifications / notification_outbox
   +---< audit_logs
```

---

## 4. Table Definitions

### 4.1 Platform & Identity

#### `public.categories`
Global business categories managed by Platform Admins.
```sql
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]+$'),
  name text not null check (char_length(name) between 2 and 80),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
```

#### `public.profiles`
Synced on `auth.users` insert via an internal trigger. Stores public/user-editable profile fields (never authorization roles).
```sql
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  email text not null,
  phone text,
  avatar_url text,
  preferred_timezone text default 'UTC',
  email_reminders_enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
```

---

### 4.2 Multi-Tenant Business Configuration

#### `public.businesses`
Core tenant table.
```sql
create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete restrict,
  category_id uuid references public.categories(id) on delete set null,
  name text not null check (char_length(name) between 2 and 120),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
  description text,
  phone text,
  email text,
  address_line1 text,
  city text,
  state text,
  postal_code text,
  country text default 'US',
  timezone text not null default 'UTC',
  logo_url text,
  cover_image_url text,
  status public.business_status not null default 'pending_verification',
  -- Booking & Queue Policies
  slot_interval_minutes integer not null default 15 check (slot_interval_minutes in (5, 10, 15, 20, 30, 60)),
  min_booking_notice_minutes integer not null default 60 check (min_booking_notice_minutes >= 0),
  max_booking_advance_days integer not null default 60 check (max_booking_advance_days between 1 and 365),
  cancellation_cutoff_minutes integer not null default 240 check (cancellation_cutoff_minutes >= 0),
  checkin_window_before_minutes integer not null default 30 check (checkin_window_before_minutes between 5 and 180),
  checkin_grace_after_minutes integer not null default 15 check (checkin_grace_after_minutes between 0 and 120),
  walk_in_queue_enabled boolean not null default true,
  prioritize_checked_in_appointments boolean not null default true,
  max_daily_queue_size integer check (max_daily_queue_size is null or max_daily_queue_size > 0),
  require_account_for_booking boolean not null default false,
  auto_confirm_bookings boolean not null default true,
  approved_at timestamptz,
  approved_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index businesses_owner_id_idx on public.businesses (owner_id);
create index businesses_category_status_idx on public.businesses (category_id, status);
```

#### `public.business_secrets`
Separated from `public.businesses` so public storefront queries can safely read `businesses` without ever exposing reception check-in secrets via the Data API.
```sql
create table public.business_secrets (
  business_id uuid primary key references public.businesses(id) on delete cascade,
  checkin_secret text not null default encode(gen_random_bytes(24), 'hex'),
  rotated_at timestamptz not null default now()
);
```

#### `public.business_hours`
Weekly recurring opening hours (`day_of_week`: 0 = Sunday .. 6 = Saturday).
```sql
create table public.business_hours (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  day_of_week smallint not null check (day_of_week between 0 and 6),
  is_closed boolean not null default false,
  open_time time,
  close_time time,
  constraint business_hours_valid_window check (
    (is_closed = true and open_time is null and close_time is null)
    or (is_closed = false and open_time is not null and close_time is not null and close_time > open_time)
  ),
  unique (business_id, day_of_week)
);
```

#### `public.business_closures`
Specific holiday or emergency closure dates/ranges.
```sql
create table public.business_closures (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  closure_date date not null,
  reason text,
  created_at timestamptz not null default now(),
  unique (business_id, closure_date)
);

create index business_closures_business_date_idx on public.business_closures (business_id, closure_date);
```

---

### 4.3 Staff, Invites & Schedules

#### `public.business_members`
Maps users to businesses with tenant-scoped role (`owner` or `staff`).
```sql
create table public.business_members (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role public.member_role not null default 'staff',
  display_name text not null check (char_length(display_name) between 1 and 100),
  job_title text,
  counter_label text, -- e.g., "Desk 2", "Chair 4" for lobby display
  is_active boolean not null default true,
  is_accepting_queue boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, user_id),
  unique (business_id, id)
);

create index business_members_user_active_idx on public.business_members (user_id, is_active);
create index business_members_business_active_idx on public.business_members (business_id, is_active);
```

#### `public.staff_invites`
Email-based invitations to join a business as `staff` or `owner`.
```sql
create table public.staff_invites (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  invited_by uuid not null references public.profiles(id) on delete cascade,
  email text not null,
  role public.member_role not null default 'staff',
  token_hash text not null unique, -- SHA-256 hash of single-use invite token
  status public.invite_status not null default 'pending',
  expires_at timestamptz not null,
  accepted_by uuid references public.profiles(id) on delete set null,
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);

create index staff_invites_business_status_idx on public.staff_invites (business_id, status);
create index staff_invites_email_idx on public.staff_invites (lower(email));
```

#### `public.staff_schedules`
Recurring weekly shifts for a staff member (allows split shifts per day, e.g., morning & afternoon).
```sql
create table public.staff_schedules (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  staff_id uuid not null,
  day_of_week smallint not null check (day_of_week between 0 and 6),
  start_time time not null,
  end_time time not null check (end_time > start_time),
  created_at timestamptz not null default now(),
  foreign key (business_id, staff_id) references public.business_members(business_id, id) on delete cascade
);

create index staff_schedules_staff_day_idx on public.staff_schedules (staff_id, day_of_week);
create index staff_schedules_business_id_idx on public.staff_schedules (business_id);
```

#### `public.staff_time_off`
Ad-hoc breaks, vacations, or blocked intervals for a staff member.
```sql
create table public.staff_time_off (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  staff_id uuid not null,
  start_at timestamptz not null,
  end_at timestamptz not null check (end_at > start_at),
  reason text,
  created_at timestamptz not null default now(),
  foreign key (business_id, staff_id) references public.business_members(business_id, id) on delete cascade
);

create index staff_time_off_staff_range_idx on public.staff_time_off using gist (staff_id, tstzrange(start_at, end_at, '[)'));
create index staff_time_off_business_id_idx on public.staff_time_off (business_id);
```

---

### 4.4 Services & Eligibility

#### `public.services`
```sql
create table public.services (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 120),
  description text,
  duration_minutes integer not null check (duration_minutes between 5 and 480),
  buffer_before_minutes integer not null default 0 check (buffer_before_minutes between 0 and 120),
  buffer_after_minutes integer not null default 0 check (buffer_after_minutes between 0 and 120),
  price numeric(10, 2) not null default 0.00 check (price >= 0),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  mode public.service_mode not null default 'both',
  queue_prefix text not null default 'A' check (queue_prefix ~ '^[A-Z0-9]{1,3}$'),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id)
);

create index services_business_active_idx on public.services (business_id, is_active, sort_order);
```

#### `public.staff_services`
Many-to-many join specifying which staff members can perform which services (composite FKs enforce same-tenant integrity).
```sql
create table public.staff_services (
  business_id uuid not null references public.businesses(id) on delete cascade,
  staff_id uuid not null,
  service_id uuid not null,
  primary key (staff_id, service_id),
  foreign key (business_id, staff_id) references public.business_members(business_id, id) on delete cascade,
  foreign key (business_id, service_id) references public.services(business_id, id) on delete cascade
);

create index staff_services_service_id_idx on public.staff_services (service_id);
create index staff_services_business_id_idx on public.staff_services (business_id);
```

---

### 4.5 Appointments (Double-Booking Prevention)

#### `public.appointments`
Stores scheduled appointments with effective blocked window `[blocked_start_at, blocked_end_at)` and an exclusion constraint that mathematically prevents overlapping active appointments for the same staff member.
```sql
create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  service_id uuid not null,
  staff_id uuid not null,
  customer_id uuid references public.profiles(id) on delete set null,
  foreign key (business_id, service_id) references public.services(business_id, id) on delete restrict,
  foreign key (business_id, staff_id) references public.business_members(business_id, id) on delete restrict,
  -- Snapshot customer contact details for receipts & desk view
  customer_name text not null check (char_length(customer_name) between 1 and 120),
  customer_email text not null,
  customer_phone text,
  -- Snapshots of service price & nominal duration at booking time
  service_name_snapshot text not null,
  price_snapshot numeric(10, 2) not null default 0.00,
  currency_snapshot text not null default 'USD',
  -- Appointment timing
  start_at timestamptz not null,
  end_at timestamptz not null check (end_at > start_at),
  blocked_start_at timestamptz not null,
  blocked_end_at timestamptz not null check (blocked_end_at >= end_at and blocked_start_at <= start_at),
  status public.appointment_status not null default 'confirmed',
  booking_code text not null, -- Human-friendly 8-char code e.g. SW-49K2P
  checkin_token text not null unique default encode(gen_random_bytes(24), 'hex'),
  notes text,
  cancellation_reason text,
  cancelled_by uuid references public.profiles(id) on delete set null,
  cancelled_at timestamptz,
  checked_in_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  unique (business_id, booking_code),

  -- CRITICAL: Database-level double-booking prevention
  constraint appointments_no_staff_overlap exclude using gist (
    staff_id with =,
    tstzrange(blocked_start_at, blocked_end_at, '[)') with &&
  ) where (status in ('pending', 'confirmed', 'checked_in', 'in_progress'))
);

create index appointments_business_start_idx on public.appointments (business_id, start_at);
create index appointments_staff_start_idx on public.appointments (staff_id, start_at);
create index appointments_customer_start_idx on public.appointments (customer_id, start_at) where customer_id is not null;
create index appointments_service_id_idx on public.appointments (service_id);
```

---

### 4.6 Real-Time Queue Management

#### `public.queue_sessions`
Daily queue ledger per business. Atomic counter `last_ticket_seq` eliminates duplicate ticket numbers under concurrency.
```sql
create table public.queue_sessions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  session_date date not null,
  status public.queue_session_status not null default 'open',
  last_ticket_seq integer not null default 0 check (last_ticket_seq >= 0),
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  unique (business_id, session_date),
  unique (business_id, id)
);

create index queue_sessions_business_date_idx on public.queue_sessions (business_id, session_date desc);
```

#### `public.queue_tickets`
Individual queue entries (both walk-ins and checked-in appointments). Ticket numbers are formatted deterministically as `service.queue_prefix || '-' || lpad(ticket_seq::text, 3, '0')` using the session-wide monotonic `ticket_seq`.
```sql
create table public.queue_tickets (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  session_id uuid not null,
  service_id uuid not null,
  appointment_id uuid unique references public.appointments(id) on delete set null,
  customer_id uuid references public.profiles(id) on delete set null,
  assigned_staff_id uuid,
  foreign key (business_id, session_id) references public.queue_sessions(business_id, id) on delete cascade,
  foreign key (business_id, service_id) references public.services(business_id, id) on delete restrict,
  foreign key (business_id, assigned_staff_id) references public.business_members(business_id, id) on delete set null,
  customer_name text not null check (char_length(customer_name) between 1 and 120),
  customer_email text,
  customer_phone text,
  ticket_seq integer not null check (ticket_seq > 0),
  ticket_number text not null, -- e.g. 'A-001'
  public_token text not null unique default encode(gen_random_bytes(20), 'hex'),
  source public.queue_source not null,
  priority_score integer not null default 0, -- e.g. 10 for checked-in appointments if prioritized
  status public.queue_ticket_status not null default 'waiting',
  estimated_duration_minutes integer not null check (estimated_duration_minutes > 0),
  joined_at timestamptz not null default now(),
  called_at timestamptz,
  serving_started_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  notes text,
  unique (session_id, ticket_seq),
  unique (session_id, ticket_number)
);

-- Hot indexes for live queue board & wait-time computation
create index queue_tickets_session_active_idx
  on public.queue_tickets (session_id, status, priority_score desc, joined_at asc)
  where status in ('waiting', 'called', 'serving');
create index queue_tickets_business_joined_idx on public.queue_tickets (business_id, joined_at desc);
create index queue_tickets_customer_idx on public.queue_tickets (customer_id) where customer_id is not null;
create index queue_tickets_staff_idx on public.queue_tickets (assigned_staff_id) where assigned_staff_id is not null;
create index queue_tickets_service_completed_idx
  on public.queue_tickets (service_id, completed_at desc)
  where status = 'completed' and serving_started_at is not null;
```

---

### 4.7 Notifications & Transactional Outbox

#### `public.notifications`
In-app user notifications.
```sql
create table public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  business_id uuid references public.businesses(id) on delete cascade,
  type text not null, -- e.g. 'booking_confirmed', 'queue_called', 'reminder_2h'
  title text not null,
  body text not null,
  action_url text,
  is_read boolean not null default false,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index notifications_user_unread_idx on public.notifications (user_id, is_read, created_at desc);
```

#### `public.notification_outbox`
Transactional email delivery queue with idempotency keys (never exposed to browser clients; RLS blocks all `anon`/`authenticated` access).
```sql
create table public.notification_outbox (
  id bigint generated always as identity primary key,
  idempotency_key text not null unique,
  recipient_email text not null,
  template_name text not null,
  payload jsonb not null default '{}'::jsonb,
  status public.outbox_status not null default 'pending',
  attempts integer not null default 0,
  last_error text,
  scheduled_for timestamptz not null default now(),
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

create index notification_outbox_pending_idx
  on public.notification_outbox (status, scheduled_for)
  where status in ('pending', 'failed');
```

---

### 4.8 Audit Logs

#### `public.audit_logs`
Immutable trail of sensitive administrative & operational actions.
```sql
create table public.audit_logs (
  id bigint generated always as identity primary key,
  business_id uuid references public.businesses(id) on delete set null,
  actor_id uuid references public.profiles(id) on delete set null,
  action text not null, -- e.g. 'business.approved', 'staff.deactivated', 'appointment.cancelled'
  target_type text not null,
  target_id text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index audit_logs_business_created_idx on public.audit_logs (business_id, created_at desc);
create index audit_logs_actor_created_idx on public.audit_logs (actor_id, created_at desc);
```

---

## 5. Private RLS Helper Functions

Placed in the non-exposed `private` schema so PostgREST never exposes them as RPC endpoints.

```sql
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create or replace function private.is_platform_admin()
returns boolean
language sql
stable
as $$
  select coalesce(
    ((select auth.jwt()) -> 'app_metadata' ->> 'platform_role') = 'admin',
    false
  );
$$;

create or replace function private.is_business_member(p_business_id uuid)
returns boolean
language sql
security definer
set search_path = ''
stable
as $$
  select exists (
    select 1
    from public.business_members bm
    where bm.business_id = p_business_id
      and bm.user_id = (select auth.uid())
      and bm.is_active = true
  );
$$;

create or replace function private.is_business_owner(p_business_id uuid)
returns boolean
language sql
security definer
set search_path = ''
stable
as $$
  select exists (
    select 1
    from public.business_members bm
    where bm.business_id = p_business_id
      and bm.user_id = (select auth.uid())
      and bm.role = 'owner'
      and bm.is_active = true
  );
$$;

revoke all on function private.is_platform_admin() from public, anon;
revoke all on function private.is_business_member(uuid) from public, anon;
revoke all on function private.is_business_owner(uuid) from public, anon;
grant execute on function private.is_platform_admin() to authenticated;
grant execute on function private.is_business_member(uuid) to authenticated;
grant execute on function private.is_business_owner(uuid) to authenticated;

-- Guard trigger: prevent Business Owners from self-approving or mutating admin-owned fields via Data API
create or replace function private.protect_business_admin_fields()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if current_user <> 'service_role' and not private.is_platform_admin() then
    if new.status is distinct from old.status
       or new.approved_at is distinct from old.approved_at
       or new.approved_by is distinct from old.approved_by
       or new.owner_id is distinct from old.owner_id then
      raise exception 'Insufficient privileges to modify protected business status or ownership fields';
    end if;
  end if;
  return new;
end;
$$;

-- Provisioning trigger: atomically create owner membership and secret record when a business is created
create or replace function private.on_business_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.business_members (business_id, user_id, role, display_name)
  select new.id, new.owner_id, 'owner', coalesce(nullif(p.full_name, ''), p.email)
  from public.profiles p where p.id = new.owner_id
  on conflict (business_id, user_id) do nothing;

  insert into public.business_secrets (business_id)
  values (new.id)
  on conflict (business_id) do nothing;

  return new;
end;
$$;

-- Internal rate-limit counter table (non-exposed schema, accessed by server routes)
create table if not exists private.rate_limit_buckets (
  bucket_key text primary key,
  hit_count integer not null default 1,
  window_reset_at timestamptz not null
);
```

---

## 6. Row Level Security (RLS) Policy Matrix

Every table in `public` executes `ALTER TABLE public.<table> ENABLE ROW LEVEL SECURITY;`.

| Table | `anon` | `authenticated` (Customer) | `authenticated` (Staff / Owner) | `authenticated` (Platform Admin) |
| :--- | :--- | :--- | :--- | :--- |
| `categories` | `SELECT` active | `SELECT` active | `SELECT` active | Full CRUD |
| `profiles` | None | `SELECT`/`UPDATE` own row (`id = (select auth.uid())`) | Same (business views read snapshot contact fields on `appointments` & `business_members`) | `SELECT` all |
| `businesses` | `SELECT` active | `SELECT` active; `INSERT` own (`owner_id = (select auth.uid())`) | `SELECT` own business; Owner `UPDATE` own business (`protect_business_admin_fields` blocks `status`/`approved_*`/`owner_id`) | Full `SELECT`/`UPDATE` (`status`, `approved_at`) |
| `business_secrets` | None | None | Owner `SELECT`/`UPDATE` own `business_id` | `SELECT` |
| `business_hours` & `business_closures` | `SELECT` for active businesses | `SELECT` for active businesses | Owner full CRUD for own business; Staff `SELECT` | `SELECT` all |
| `business_members` | `SELECT` active staff display fields via public view | `SELECT` active staff of active businesses | `SELECT` own business members; Owner CRUD (cannot remove sole owner) | `SELECT`/`UPDATE` |
| `staff_invites` | None | `SELECT` own pending invite by verified JWT email (acceptance executed via server API validating `token_hash`) | Owner CRUD for own business | `SELECT` |
| `staff_schedules` | `SELECT` schedules for active businesses | `SELECT` for active businesses | Staff CRUD own rows; Owner CRUD all in business | `SELECT` |
| `staff_time_off` | None (slot calculation runs server-side; prevents leaking `reason` PII) | None | Staff CRUD own rows; Owner CRUD all in business | `SELECT` |
| `services` & `staff_services` | `SELECT` active services of active businesses | `SELECT` active services | Staff `SELECT` all; Owner full CRUD | `SELECT` |
| `appointments` | None (guest pass & booking use validated server API + `checkin_token`) | `SELECT` own (`customer_id = (select auth.uid())`) only — all bookings/reschedules/cancels run via validated server API/RPCs | `SELECT` all in own business; `INSERT`/`UPDATE` in own business | `SELECT` (metadata/support) |
| `queue_sessions` | `SELECT` open sessions of active businesses | `SELECT` open sessions | `SELECT`/`INSERT`/`UPDATE` in own business | `SELECT` |
| `queue_tickets` | None (lobby display & `/queue/[token]` receive Realtime Broadcast signal + fetch sanitized server APIs) | `SELECT` own (`customer_id = (select auth.uid())`) only — queue join/cancel run via validated server API/RPCs | `SELECT`/`INSERT`/`UPDATE` in own business (includes `postgres_changes` Realtime) | `SELECT` |
| `notifications` | None | `SELECT`/`UPDATE` (`is_read`, `read_at`) own (`user_id = (select auth.uid())`) | Same | Same |
| `notification_outbox` | None | None | None | None (server `service_role` only) |
| `audit_logs` | None | None | Owner `SELECT` own business logs | `SELECT` all |

### Representative RLS Policies (SQL Examples)

```sql
-- 1. Appointments: Customer reads own, Business Member reads business's
create policy appointments_select_authenticated
  on public.appointments for select
  to authenticated
  using (
    customer_id = (select auth.uid())
    or (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

-- 2. Appointments: Update requires SELECT policy + both USING and WITH CHECK
create policy appointments_update_staff
  on public.appointments for update
  to authenticated
  using ((select private.is_business_member(business_id)))
  with check ((select private.is_business_member(business_id)));

-- 3. Profiles: Self update prevents changing id
create policy profiles_update_self
  on public.profiles for update
  to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- 4. Queue Tickets: Staff manages business queue
create policy queue_tickets_staff_all
  on public.queue_tickets for all
  to authenticated
  using ((select private.is_business_member(business_id)))
  with check ((select private.is_business_member(business_id)));
```

### Safe Public Views (`security_invoker = true`)
Because `business_secrets` is isolated into its own owner-only table, `public.businesses` holds no secret tokens. Public storefront reads still use a projection view (`WITH (security_invoker = true)`) for clean API boundaries:
```sql
create view public.public_businesses
with (security_invoker = true)
as
select
  id, category_id, name, slug, description, phone, email,
  address_line1, city, state, postal_code, country, timezone, logo_url,
  slot_interval_minutes, min_booking_notice_minutes, max_booking_advance_days,
  cancellation_cutoff_minutes, walk_in_queue_enabled, prioritize_checked_in_appointments,
  require_account_for_booking
from public.businesses
where status = 'active';
```

---

## 7. Transactional PostgreSQL RPCs (Concurrency-Critical Paths)

1. **`public.book_appointment(...)`** (called from validated server endpoint):
   - Validates `services.mode in ('appointment_only', 'both')`, business is `active`, service is `active`, and staff performs service.
   - If `p_staff_id` is explicit: acquires `pg_advisory_xact_lock(hashtext(p_staff_id::text || ':' || p_date::text))`.
   - If `p_staff_id` is `NULL` ("First Available"): acquires `pg_advisory_xact_lock(hashtext('book:' || p_business_id::text || ':' || p_date::text))`, iterates eligible active staff `ORDER BY id ASC`, selects the first staff whose shift covers `[blocked_start_at, blocked_end_at)` without time-off or overlapping appointments.
   - Inserts `appointments` row (triggering `appointments_no_staff_overlap` exclusion check).
   - Inserts confirmation rows into `notifications` and `notification_outbox`.
2. **`public.reschedule_appointment(...)`**:
   - Locks existing appointment `FOR UPDATE`, verifies ownership/cutoff policy, recomputes `end_at`, `blocked_start_at`, and `blocked_end_at`, and updates atomically (exclusion constraint validates new window before commit; rollback preserves original slot on conflict).
3. **`public.issue_queue_ticket(...)`**:
   - Upserts today's `queue_sessions` row (`ON CONFLICT (business_id, session_date) DO NOTHING`), locks session row `FOR UPDATE`, verifies `status = 'open'` and `max_daily_queue_size` not exceeded, verifies `services.mode in ('queue_only', 'both')` for walk-ins (checked-in appointments allowed regardless of `queue_only` flag), increments `last_ticket_seq`, formats `ticket_number = queue_prefix || '-' || lpad(ticket_seq::text, 3, '0')`, computes `priority_score` from `businesses.prioritize_checked_in_appointments`, inserts `queue_tickets` row, and enqueues outbox notification.
4. **`public.advance_queue_ticket(...)`**:
   - Locks target ticket (or picks next `waiting` ticket ordered by `priority_score desc, joined_at asc FOR UPDATE SKIP LOCKED`) so two staff members clicking "Call Next" simultaneously never call the same customer.
5. **`public.analytics_business_summary(...)`**:
   - Pure SQL `SECURITY INVOKER` aggregate query returning KPI counts, hourly distribution, service breakdown, and staff metrics within `[p_start_date, p_end_date]` in the business's timezone.

---

## 8. Auth Sync Trigger & Supabase Storage Buckets

### 8.1 Profile Provisioning Trigger (`auth.users` -> `public.profiles`)
- Trigger function `private.handle_new_user()` (`SECURITY DEFINER`, `SET search_path = ''`) fires `AFTER INSERT ON auth.users` and inserts into `public.profiles (id, email, full_name)`.
- `full_name` is purely cosmetic display text; authorization never reads `raw_user_meta_data`.

### 8.2 Storage Buckets & RLS (`storage.objects`)
- **`business-logos`** (Public read, size limit 2MB, MIME `image/png, image/jpeg, image/webp`):
  - Object path convention: `<business_id>/logo.<ext>`
  - Policies: `SELECT` public (`anon`/`authenticated`), `INSERT` + `UPDATE` + `DELETE` restricted to `private.is_business_owner((storage.foldername(name))[1]::uuid)` (note: `SELECT` + `INSERT` + `UPDATE` are all required for file replacement/upsert).
- **`user-avatars`** (Public read, size limit 2MB, MIME `image/png, image/jpeg, image/webp`):
  - Object path convention: `<user_id>/avatar.<ext>`
  - Policies: `SELECT` public, `INSERT` + `UPDATE` + `DELETE` restricted to `(storage.foldername(name))[1] = (select auth.uid())::text`.
