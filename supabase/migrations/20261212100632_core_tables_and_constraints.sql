-- Migration 02: Core relational tables, composite tenant FKs, indexes, and exclusion constraints

set local search_path = public, extensions;

create schema if not exists private;
revoke all on schema private from public, anon;

-- 1. Platform & Identity
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]+$'),
  name text not null check (char_length(name) between 2 and 80),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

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

-- 2. Multi-Tenant Business Configuration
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
  status public.business_status not null default 'pending_verification',
  slot_interval_minutes integer not null default 15 check (slot_interval_minutes in (5, 10, 15, 20, 30, 60)),
  min_booking_notice_minutes integer not null default 60 check (min_booking_notice_minutes >= 0),
  max_booking_advance_days integer not null default 60 check (max_booking_advance_days between 1 and 365),
  cancellation_cutoff_minutes integer not null default 240 check (cancellation_cutoff_minutes >= 0),
  checkin_window_before_minutes integer not null default 30 check (checkin_window_before_minutes between 5 and 180),
  checkin_grace_after_minutes integer not null default 15 check (checkin_grace_after_minutes between 0 and 120),
  walk_in_queue_enabled boolean not null default true,
  prioritize_checked_in_appointments boolean not null default true,
  max_daily_queue_size integer check (max_daily_queue_size is null or max_daily_queue_size > 0),
  require_account_for_booking boolean not null default true,
  approved_at timestamptz,
  approved_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index businesses_owner_id_idx on public.businesses (owner_id);
create index businesses_category_status_idx on public.businesses (category_id, status);
create index businesses_approved_by_idx on public.businesses (approved_by) where approved_by is not null;

create table public.business_secrets (
  business_id uuid primary key references public.businesses(id) on delete cascade,
  checkin_secret text not null default encode(extensions.gen_random_bytes(24), 'hex'),
  rotated_at timestamptz not null default now()
);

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

create table public.business_closures (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  closure_date date not null,
  reason text,
  created_at timestamptz not null default now(),
  unique (business_id, closure_date)
);

create index business_closures_business_date_idx on public.business_closures (business_id, closure_date);

-- 3. Staff, Invites & Schedules
create table public.business_members (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role public.member_role not null default 'staff',
  display_name text not null check (char_length(display_name) between 1 and 100),
  job_title text,
  counter_label text,
  is_active boolean not null default true,
  is_accepting_queue boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, user_id),
  unique (business_id, id)
);

create index business_members_user_active_idx on public.business_members (user_id, is_active);
create index business_members_business_active_idx on public.business_members (business_id, is_active);

create table public.staff_invites (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  invited_by uuid not null references public.profiles(id) on delete cascade,
  email text not null,
  role public.member_role not null default 'staff',
  token_hash text not null unique,
  status public.invite_status not null default 'pending',
  expires_at timestamptz not null,
  accepted_by uuid references public.profiles(id) on delete set null,
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);

create index staff_invites_business_status_idx on public.staff_invites (business_id, status);
create index staff_invites_email_idx on public.staff_invites (lower(email));
create index staff_invites_invited_by_idx on public.staff_invites (invited_by);
create index staff_invites_accepted_by_idx on public.staff_invites (accepted_by) where accepted_by is not null;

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

-- 4. Services & Eligibility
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

-- 5. Appointments (Double-Booking Prevention)
create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  service_id uuid not null,
  staff_id uuid not null,
  customer_id uuid references public.profiles(id) on delete set null,
  customer_name text not null check (char_length(customer_name) between 1 and 120),
  customer_email text not null,
  customer_phone text,
  service_name_snapshot text not null,
  price_snapshot numeric(10, 2) not null default 0.00 check (price_snapshot >= 0),
  currency_snapshot text not null default 'USD' check (currency_snapshot ~ '^[A-Z]{3}$'),
  start_at timestamptz not null,
  end_at timestamptz not null check (end_at > start_at),
  blocked_start_at timestamptz not null,
  blocked_end_at timestamptz not null check (blocked_end_at >= end_at and blocked_start_at <= start_at),
  status public.appointment_status not null default 'confirmed',
  booking_code text not null,
  checkin_token text not null unique default encode(extensions.gen_random_bytes(24), 'hex'),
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
  foreign key (business_id, service_id) references public.services(business_id, id) on delete restrict,
  foreign key (business_id, staff_id) references public.business_members(business_id, id) on delete restrict,
  constraint appointments_no_staff_overlap exclude using gist (
    staff_id with =,
    tstzrange(blocked_start_at, blocked_end_at, '[)') with &&
  ) where (status in ('pending', 'confirmed', 'checked_in', 'in_progress'))
);

create index appointments_business_start_idx on public.appointments (business_id, start_at);
create index appointments_staff_start_idx on public.appointments (staff_id, start_at);
create index appointments_customer_start_idx on public.appointments (customer_id, start_at) where customer_id is not null;
create index appointments_service_id_idx on public.appointments (service_id);
create index appointments_cancelled_by_idx on public.appointments (cancelled_by) where cancelled_by is not null;

-- 6. Real-Time Queue Management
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

create table public.queue_tickets (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  session_id uuid not null,
  service_id uuid not null,
  appointment_id uuid unique references public.appointments(id) on delete set null,
  customer_id uuid references public.profiles(id) on delete set null,
  assigned_staff_id uuid,
  customer_name text not null check (char_length(customer_name) between 1 and 120),
  customer_email text,
  customer_phone text,
  ticket_seq integer not null check (ticket_seq > 0),
  ticket_number text not null,
  public_token text not null unique default encode(extensions.gen_random_bytes(20), 'hex'),
  source public.queue_source not null,
  priority_score integer not null default 0,
  status public.queue_ticket_status not null default 'waiting',
  estimated_duration_minutes integer not null check (estimated_duration_minutes > 0),
  joined_at timestamptz not null default now(),
  called_at timestamptz,
  serving_started_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  notes text,
  unique (session_id, ticket_seq),
  unique (session_id, ticket_number),
  foreign key (business_id, session_id) references public.queue_sessions(business_id, id) on delete cascade,
  foreign key (business_id, service_id) references public.services(business_id, id) on delete restrict,
  foreign key (business_id, assigned_staff_id) references public.business_members(business_id, id) on delete set null
);

create index queue_tickets_session_active_idx
  on public.queue_tickets (session_id, status, priority_score desc, joined_at asc)
  where status in ('waiting', 'called', 'serving');
create index queue_tickets_business_joined_idx on public.queue_tickets (business_id, joined_at desc);
create index queue_tickets_customer_idx on public.queue_tickets (customer_id) where customer_id is not null;
create index queue_tickets_staff_idx on public.queue_tickets (assigned_staff_id) where assigned_staff_id is not null;
create index queue_tickets_service_completed_idx
  on public.queue_tickets (service_id, completed_at desc)
  where status = 'completed' and serving_started_at is not null;

-- 7. Notifications & Transactional Outbox
create table public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  business_id uuid references public.businesses(id) on delete cascade,
  type text not null,
  title text not null,
  body text not null,
  action_url text,
  is_read boolean not null default false,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index notifications_user_unread_idx on public.notifications (user_id, is_read, created_at desc);
create index notifications_business_id_idx on public.notifications (business_id) where business_id is not null;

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

-- 8. Audit Logs & Private Rate Limiting
create table public.audit_logs (
  id bigint generated always as identity primary key,
  business_id uuid references public.businesses(id) on delete set null,
  actor_id uuid references public.profiles(id) on delete set null,
  action text not null,
  target_type text not null,
  target_id text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index audit_logs_business_created_idx on public.audit_logs (business_id, created_at desc);
create index audit_logs_actor_created_idx on public.audit_logs (actor_id, created_at desc);

create table private.rate_limit_buckets (
  bucket_key text primary key,
  hit_count integer not null default 1 check (hit_count >= 0),
  window_reset_at timestamptz not null
);
