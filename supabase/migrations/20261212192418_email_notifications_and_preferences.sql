-- Migration 08: Transactional email delivery logging, retry claiming, and business notification preferences

-- 1. Business owner notification & automated reminder preferences
alter table public.businesses
  add column if not exists notify_owner_new_booking boolean not null default true,
  add column if not exists notify_owner_cancellation boolean not null default true,
  add column if not exists notify_owner_pending_request boolean not null default true,
  add column if not exists notify_owner_upcoming_reminder boolean not null default true,
  add column if not exists send_customer_24h_reminder boolean not null default true,
  add column if not exists send_customer_1h_reminder boolean not null default false;

-- 2. Extend notification_outbox for provider tracking & exponential retry scheduling
alter table public.notification_outbox
  add column if not exists provider text,
  add column if not exists provider_message_id text,
  add column if not exists next_retry_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

create index if not exists notification_outbox_retry_idx
  on public.notification_outbox (status, scheduled_for, next_retry_at)
  where status in ('pending', 'failed', 'processing');

create index if not exists appointments_upcoming_reminder_idx
  on public.appointments (status, start_at)
  where status = 'confirmed';

-- 3. Immutable delivery attempt logs (service_role only; zero client RLS exposure)
create table if not exists public.notification_delivery_logs (
  id bigint generated always as identity primary key,
  outbox_id bigint not null references public.notification_outbox(id) on delete cascade,
  idempotency_key text not null,
  template_name text not null,
  recipient_email text not null,
  provider text not null,
  attempt_number integer not null check (attempt_number > 0),
  status public.outbox_status not null check (status in ('sent', 'failed')),
  provider_message_id text,
  http_status integer,
  error_message text,
  created_at timestamptz not null default now()
);

alter table public.notification_delivery_logs enable row level security;

create index if not exists notification_delivery_logs_outbox_idx
  on public.notification_delivery_logs (outbox_id, created_at desc);

create index if not exists notification_delivery_logs_created_idx
  on public.notification_delivery_logs (created_at desc);

-- 4. Atomic SKIP LOCKED worker claim function (service_role only)
create or replace function public.claim_notification_outbox(
  p_limit integer default 25,
  p_max_attempts integer default 5
)
returns setof public.notification_outbox
language plpgsql
security invoker
set search_path = ''
as $$
begin
  return query
  with due as (
    select o.id
    from public.notification_outbox o
    where (
      (o.status = 'pending' and o.scheduled_for <= now())
      or (
        o.status = 'failed'
        and o.attempts < greatest(1, p_max_attempts)
        and o.next_retry_at is not null
        and o.next_retry_at <= now()
      )
      or (
        o.status = 'processing'
        and o.updated_at <= now() - interval '10 minutes'
        and o.attempts < greatest(1, p_max_attempts)
      )
    )
    order by coalesce(o.next_retry_at, o.scheduled_for) asc, o.id asc
    limit greatest(1, least(coalesce(p_limit, 25), 100))
    for update skip locked
  )
  update public.notification_outbox target
  set
    status = 'processing',
    attempts = target.attempts + 1,
    updated_at = now()
  from due
  where target.id = due.id
  returning target.*;
end;
$$;

revoke all on function public.claim_notification_outbox(integer, integer) from public, anon, authenticated;
grant execute on function public.claim_notification_outbox(integer, integer) to service_role;
