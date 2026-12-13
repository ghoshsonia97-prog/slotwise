-- Migration 04: Row Level Security (RLS) policies and security_invoker views

-- Enable RLS on every table in public and private
alter table public.categories enable row level security;
alter table public.profiles enable row level security;
alter table public.businesses enable row level security;
alter table public.business_secrets enable row level security;
alter table public.business_hours enable row level security;
alter table public.business_closures enable row level security;
alter table public.business_members enable row level security;
alter table public.staff_invites enable row level security;
alter table public.staff_schedules enable row level security;
alter table public.staff_time_off enable row level security;
alter table public.services enable row level security;
alter table public.staff_services enable row level security;
alter table public.appointments enable row level security;
alter table public.queue_sessions enable row level security;
alter table public.queue_tickets enable row level security;
alter table public.notifications enable row level security;
alter table public.notification_outbox enable row level security;
alter table public.audit_logs enable row level security;
alter table private.rate_limit_buckets enable row level security;

-- 1. categories
create policy categories_select_anon
  on public.categories for select
  to anon
  using (is_active = true);

create policy categories_select_authenticated
  on public.categories for select
  to authenticated
  using (is_active = true or (select private.is_platform_admin()));

create policy categories_admin_insert
  on public.categories for insert
  to authenticated
  with check ((select private.is_platform_admin()));

create policy categories_admin_update
  on public.categories for update
  to authenticated
  using ((select private.is_platform_admin()))
  with check ((select private.is_platform_admin()));

create policy categories_admin_delete
  on public.categories for delete
  to authenticated
  using ((select private.is_platform_admin()));

-- 2. profiles (strictly self or platform admin)
create policy profiles_select_self_or_admin
  on public.profiles for select
  to authenticated
  using (
    id = (select auth.uid())
    or (select private.is_platform_admin())
  );

create policy profiles_update_self
  on public.profiles for update
  to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- 3. businesses
create policy businesses_select_anon
  on public.businesses for select
  to anon
  using (status = 'active');

create policy businesses_select_authenticated
  on public.businesses for select
  to authenticated
  using (
    status = 'active'
    or owner_id = (select auth.uid())
    or (select private.is_business_member(id))
    or (select private.is_platform_admin())
  );

create policy businesses_insert_owner
  on public.businesses for insert
  to authenticated
  with check (
    owner_id = (select auth.uid())
    and status = 'pending_verification'
    and approved_at is null
    and approved_by is null
  );

create policy businesses_update_owner_or_admin
  on public.businesses for update
  to authenticated
  using (
    (select private.is_business_owner(id))
    or (select private.is_platform_admin())
  )
  with check (
    (select private.is_business_owner(id))
    or (select private.is_platform_admin())
  );

-- 4. business_secrets (never readable by anon or staff; owner & admin only)
create policy business_secrets_select_owner_or_admin
  on public.business_secrets for select
  to authenticated
  using (
    (select private.is_business_owner(business_id))
    or (select private.is_platform_admin())
  );

create policy business_secrets_update_owner
  on public.business_secrets for update
  to authenticated
  using ((select private.is_business_owner(business_id)))
  with check ((select private.is_business_owner(business_id)));

-- 5. business_hours
create policy business_hours_select_anon
  on public.business_hours for select
  to anon
  using (
    exists (
      select 1 from public.businesses b
      where b.id = business_id and b.status = 'active'
    )
  );

create policy business_hours_select_authenticated
  on public.business_hours for select
  to authenticated
  using (
    exists (
      select 1 from public.businesses b
      where b.id = business_id and b.status = 'active'
    )
    or (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

create policy business_hours_owner_insert
  on public.business_hours for insert
  to authenticated
  with check ((select private.is_business_owner(business_id)));

create policy business_hours_owner_update
  on public.business_hours for update
  to authenticated
  using ((select private.is_business_owner(business_id)))
  with check ((select private.is_business_owner(business_id)));

create policy business_hours_owner_delete
  on public.business_hours for delete
  to authenticated
  using ((select private.is_business_owner(business_id)));

-- 6. business_closures
create policy business_closures_select_anon
  on public.business_closures for select
  to anon
  using (
    exists (
      select 1 from public.businesses b
      where b.id = business_id and b.status = 'active'
    )
  );

create policy business_closures_select_authenticated
  on public.business_closures for select
  to authenticated
  using (
    exists (
      select 1 from public.businesses b
      where b.id = business_id and b.status = 'active'
    )
    or (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

create policy business_closures_owner_insert
  on public.business_closures for insert
  to authenticated
  with check ((select private.is_business_owner(business_id)));

create policy business_closures_owner_update
  on public.business_closures for update
  to authenticated
  using ((select private.is_business_owner(business_id)))
  with check ((select private.is_business_owner(business_id)));

create policy business_closures_owner_delete
  on public.business_closures for delete
  to authenticated
  using ((select private.is_business_owner(business_id)));

-- 7. business_members (restrict anon to non-PII public display columns; keep user_id & role private)
revoke select on public.business_members from anon;
grant select (id, business_id, display_name, job_title, counter_label, is_active, is_accepting_queue)
  on public.business_members to anon;

create policy business_members_select_anon_active
  on public.business_members for select
  to anon
  using (
    is_active = true
    and exists (
      select 1 from public.businesses b
      where b.id = business_id and b.status = 'active'
    )
  );

create policy business_members_select_authenticated
  on public.business_members for select
  to authenticated
  using (
    (
      is_active = true
      and exists (
        select 1 from public.businesses b
        where b.id = business_id and b.status = 'active'
      )
    )
    or (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

create policy business_members_owner_insert
  on public.business_members for insert
  to authenticated
  with check ((select private.is_business_owner(business_id)));

create policy business_members_owner_or_admin_update
  on public.business_members for update
  to authenticated
  using (
    (select private.is_business_owner(business_id))
    or (select private.is_platform_admin())
  )
  with check (
    (select private.is_business_owner(business_id))
    or (select private.is_platform_admin())
  );

create policy business_members_owner_delete
  on public.business_members for delete
  to authenticated
  using ((select private.is_business_owner(business_id)));

-- 8. staff_invites
create policy staff_invites_select_owner_invitee_or_admin
  on public.staff_invites for select
  to authenticated
  using (
    (select private.is_business_owner(business_id))
    or (select private.is_platform_admin())
    or (
      status = 'pending'
      and lower(email) = lower(coalesce((select auth.jwt()) ->> 'email', ''))
    )
  );

create policy staff_invites_owner_insert
  on public.staff_invites for insert
  to authenticated
  with check (
    (select private.is_business_owner(business_id))
    and invited_by = (select auth.uid())
  );

create policy staff_invites_owner_update
  on public.staff_invites for update
  to authenticated
  using ((select private.is_business_owner(business_id)))
  with check ((select private.is_business_owner(business_id)));

create policy staff_invites_owner_delete
  on public.staff_invites for delete
  to authenticated
  using ((select private.is_business_owner(business_id)));

-- 9. staff_schedules
create policy staff_schedules_select_anon
  on public.staff_schedules for select
  to anon
  using (
    exists (
      select 1
      from public.businesses b
      join public.business_members bm on bm.business_id = b.id
      where b.id = staff_schedules.business_id
        and b.status = 'active'
        and bm.id = staff_schedules.staff_id
        and bm.is_active = true
    )
  );

create policy staff_schedules_select_authenticated
  on public.staff_schedules for select
  to authenticated
  using (
    exists (
      select 1
      from public.businesses b
      join public.business_members bm on bm.business_id = b.id
      where b.id = staff_schedules.business_id
        and b.status = 'active'
        and bm.id = staff_schedules.staff_id
        and bm.is_active = true
    )
    or (select private.is_business_member(staff_schedules.business_id))
    or (select private.is_platform_admin())
  );

create policy staff_schedules_manage_self_or_owner_insert
  on public.staff_schedules for insert
  to authenticated
  with check (
    (select private.is_business_owner(business_id))
    or (
      (select private.is_business_member(business_id))
      and (select private.is_self_staff(staff_id))
    )
  );

create policy staff_schedules_manage_self_or_owner_update
  on public.staff_schedules for update
  to authenticated
  using (
    (select private.is_business_owner(business_id))
    or (select private.is_self_staff(staff_id))
  )
  with check (
    (select private.is_business_owner(business_id))
    or (
      (select private.is_business_member(business_id))
      and (select private.is_self_staff(staff_id))
    )
  );

create policy staff_schedules_manage_self_or_owner_delete
  on public.staff_schedules for delete
  to authenticated
  using (
    (select private.is_business_owner(business_id))
    or (select private.is_self_staff(staff_id))
  );

-- 10. staff_time_off (no anon or customer access to protect reason PII)
create policy staff_time_off_select_member_or_admin
  on public.staff_time_off for select
  to authenticated
  using (
    (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

create policy staff_time_off_insert_self_or_owner
  on public.staff_time_off for insert
  to authenticated
  with check (
    (select private.is_business_owner(business_id))
    or (
      (select private.is_business_member(business_id))
      and (select private.is_self_staff(staff_id))
    )
  );

create policy staff_time_off_update_self_or_owner
  on public.staff_time_off for update
  to authenticated
  using (
    (select private.is_business_owner(business_id))
    or (select private.is_self_staff(staff_id))
  )
  with check (
    (select private.is_business_owner(business_id))
    or (
      (select private.is_business_member(business_id))
      and (select private.is_self_staff(staff_id))
    )
  );

create policy staff_time_off_delete_self_or_owner
  on public.staff_time_off for delete
  to authenticated
  using (
    (select private.is_business_owner(business_id))
    or (select private.is_self_staff(staff_id))
  );

-- 11. services
create policy services_select_anon
  on public.services for select
  to anon
  using (
    is_active = true
    and exists (
      select 1 from public.businesses b
      where b.id = business_id and b.status = 'active'
    )
  );

create policy services_select_authenticated
  on public.services for select
  to authenticated
  using (
    (
      is_active = true
      and exists (
        select 1 from public.businesses b
        where b.id = business_id and b.status = 'active'
      )
    )
    or (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

create policy services_owner_insert
  on public.services for insert
  to authenticated
  with check ((select private.is_business_owner(business_id)));

create policy services_owner_update
  on public.services for update
  to authenticated
  using ((select private.is_business_owner(business_id)))
  with check ((select private.is_business_owner(business_id)));

create policy services_owner_delete
  on public.services for delete
  to authenticated
  using ((select private.is_business_owner(business_id)));

-- 12. staff_services
create policy staff_services_select_anon
  on public.staff_services for select
  to anon
  using (
    exists (
      select 1
      from public.businesses b
      join public.services s on s.id = staff_services.service_id and s.business_id = b.id
      join public.business_members bm on bm.id = staff_services.staff_id and bm.business_id = b.id
      where b.id = staff_services.business_id
        and b.status = 'active'
        and s.is_active = true
        and bm.is_active = true
    )
  );

create policy staff_services_select_authenticated
  on public.staff_services for select
  to authenticated
  using (
    exists (
      select 1
      from public.businesses b
      join public.services s on s.id = staff_services.service_id and s.business_id = b.id
      join public.business_members bm on bm.id = staff_services.staff_id and bm.business_id = b.id
      where b.id = staff_services.business_id
        and b.status = 'active'
        and s.is_active = true
        and bm.is_active = true
    )
    or (select private.is_business_member(staff_services.business_id))
    or (select private.is_platform_admin())
  );

create policy staff_services_owner_insert
  on public.staff_services for insert
  to authenticated
  with check ((select private.is_business_owner(business_id)));

create policy staff_services_owner_delete
  on public.staff_services for delete
  to authenticated
  using ((select private.is_business_owner(business_id)));

-- 13. appointments (Customer SELECT-only via PostgREST; mutations via validated server APIs/RPCs)
create policy appointments_select_customer_member_or_admin
  on public.appointments for select
  to authenticated
  using (
    customer_id = (select auth.uid())
    or (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

create policy appointments_member_insert
  on public.appointments for insert
  to authenticated
  with check ((select private.is_business_member(business_id)));

create policy appointments_member_update
  on public.appointments for update
  to authenticated
  using ((select private.is_business_member(business_id)))
  with check ((select private.is_business_member(business_id)));

-- 14. queue_sessions
create policy queue_sessions_select_anon
  on public.queue_sessions for select
  to anon
  using (
    status in ('open', 'paused')
    and exists (
      select 1 from public.businesses b
      where b.id = business_id and b.status = 'active'
    )
  );

create policy queue_sessions_select_authenticated
  on public.queue_sessions for select
  to authenticated
  using (
    (
      status in ('open', 'paused')
      and exists (
        select 1 from public.businesses b
        where b.id = business_id and b.status = 'active'
      )
    )
    or (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

create policy queue_sessions_member_insert
  on public.queue_sessions for insert
  to authenticated
  with check ((select private.is_business_member(business_id)));

create policy queue_sessions_member_update
  on public.queue_sessions for update
  to authenticated
  using ((select private.is_business_member(business_id)))
  with check ((select private.is_business_member(business_id)));

-- 15. queue_tickets (Zero anon access; Customer SELECT-only on own tickets; Staff full business access)
create policy queue_tickets_select_customer_member_or_admin
  on public.queue_tickets for select
  to authenticated
  using (
    customer_id = (select auth.uid())
    or (select private.is_business_member(business_id))
    or (select private.is_platform_admin())
  );

create policy queue_tickets_member_insert
  on public.queue_tickets for insert
  to authenticated
  with check ((select private.is_business_member(business_id)));

create policy queue_tickets_member_update
  on public.queue_tickets for update
  to authenticated
  using ((select private.is_business_member(business_id)))
  with check ((select private.is_business_member(business_id)));

-- 16. notifications (Users may only read and mark is_read/read_at on their own notifications)
create policy notifications_select_self
  on public.notifications for select
  to authenticated
  using (user_id = (select auth.uid()));

create policy notifications_update_self
  on public.notifications for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke update on public.notifications from authenticated;
grant update (is_read, read_at) on public.notifications to authenticated;

-- 17. notification_outbox: RLS enabled, zero client policies (service_role only)

-- 18. audit_logs (immutable from client; Owner reads own business, Admin reads all)
create policy audit_logs_select_owner_or_admin
  on public.audit_logs for select
  to authenticated
  using (
    (business_id is not null and (select private.is_business_owner(business_id)))
    or (select private.is_platform_admin())
  );

-- 19. Safe public views (Postgres 15+ security_invoker = true)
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
  require_account_for_booking
from public.businesses
where status = 'active';

create or replace view public.public_business_staff
with (security_invoker = true)
as
select
  bm.id,
  bm.business_id,
  bm.display_name,
  bm.job_title,
  bm.counter_label,
  bm.is_accepting_queue
from public.business_members bm
join public.businesses b on b.id = bm.business_id
where bm.is_active = true
  and b.status = 'active';

-- Explicit Data API & service_role table privileges (least-privilege grants)
revoke truncate on all tables in schema public from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

grant select on public.categories to anon;
grant select, insert, update, delete on public.categories to authenticated;

grant select, update on public.profiles to authenticated;

grant select on public.businesses to anon;
grant select, insert, update on public.businesses to authenticated;

grant select, update on public.business_secrets to authenticated;

grant select on public.business_hours to anon;
grant select, insert, update, delete on public.business_hours to authenticated;

grant select on public.business_closures to anon;
grant select, insert, update, delete on public.business_closures to authenticated;

grant select, insert, update, delete on public.business_members to authenticated;

grant select, insert, update, delete on public.staff_invites to authenticated;

grant select on public.staff_schedules to anon;
grant select, insert, update, delete on public.staff_schedules to authenticated;

grant select, insert, update, delete on public.staff_time_off to authenticated;

grant select on public.services to anon;
grant select, insert, update, delete on public.services to authenticated;

grant select on public.staff_services to anon;
grant select, insert, delete on public.staff_services to authenticated;

grant select, insert, update on public.appointments to authenticated;

grant select on public.queue_sessions to anon;
grant select, insert, update on public.queue_sessions to authenticated;

grant select, insert, update on public.queue_tickets to authenticated;

grant select on public.notifications to authenticated;
grant select on public.audit_logs to authenticated;

grant select on public.public_businesses to anon, authenticated;
grant select on public.public_business_staff to anon, authenticated;
