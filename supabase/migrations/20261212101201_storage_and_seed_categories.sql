-- Migration 06: Storage buckets, Storage RLS policies, and reference category seed data

-- 1. Provision Storage buckets (idempotent)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('business-logos', 'business-logos', true, 2097152, array['image/png', 'image/jpeg', 'image/webp']),
  ('user-avatars', 'user-avatars', true, 2097152, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set
    public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

-- 2. Storage RLS policies (SELECT + INSERT + UPDATE + DELETE required for upsert)
-- business-logos: path convention `<business_id>/logo.<ext>`
-- CASE expression prevents planner from evaluating ::uuid cast on non-UUID folder paths.
create policy business_logos_owner_select
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'business-logos'
    and case
      when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (select private.is_business_owner(((storage.foldername(name))[1])::uuid))
      else false
    end
  );

create policy business_logos_owner_insert
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'business-logos'
    and case
      when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (select private.is_business_owner(((storage.foldername(name))[1])::uuid))
      else false
    end
  );

create policy business_logos_owner_update
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'business-logos'
    and case
      when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (select private.is_business_owner(((storage.foldername(name))[1])::uuid))
      else false
    end
  )
  with check (
    bucket_id = 'business-logos'
    and case
      when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (select private.is_business_owner(((storage.foldername(name))[1])::uuid))
      else false
    end
  );

create policy business_logos_owner_delete
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'business-logos'
    and case
      when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (select private.is_business_owner(((storage.foldername(name))[1])::uuid))
      else false
    end
  );

-- user-avatars: path convention `<user_id>/avatar.<ext>`
create policy user_avatars_self_select
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'user-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy user_avatars_self_insert
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'user-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy user_avatars_self_update
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'user-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'user-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy user_avatars_self_delete
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'user-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- 3. Reference category seed data (no synthetic businesses or bookings)
insert into public.categories (slug, name, sort_order)
values
  ('clinics-healthcare', 'Clinics & Healthcare', 1),
  ('salons-barbershops', 'Salons & Barbershops', 2),
  ('wellness-therapy', 'Wellness & Therapy', 3),
  ('auto-repair', 'Auto & Equipment Service', 4),
  ('legal-consulting', 'Legal & Consulting', 5),
  ('government-civic', 'Government & Civic Offices', 6),
  ('other-services', 'Other Services', 99)
on conflict (slug) do nothing;
