-- Migration 01: Extensions and custom enum types
-- Installs extensions into the non-exposed `extensions` schema per Supabase lint 0014.

create schema if not exists extensions;

create extension if not exists btree_gist with schema extensions;
create extension if not exists pgcrypto with schema extensions;

do $$
begin
  if not exists (select 1 from pg_type where typname = 'business_status' and typnamespace = 'public'::regnamespace) then
    create type public.business_status as enum ('pending_verification', 'active', 'suspended', 'archived');
  end if;

  if not exists (select 1 from pg_type where typname = 'member_role' and typnamespace = 'public'::regnamespace) then
    create type public.member_role as enum ('owner', 'staff');
  end if;

  if not exists (select 1 from pg_type where typname = 'invite_status' and typnamespace = 'public'::regnamespace) then
    create type public.invite_status as enum ('pending', 'accepted', 'revoked', 'expired');
  end if;

  if not exists (select 1 from pg_type where typname = 'service_mode' and typnamespace = 'public'::regnamespace) then
    create type public.service_mode as enum ('appointment_only', 'queue_only', 'both');
  end if;

  if not exists (select 1 from pg_type where typname = 'appointment_status' and typnamespace = 'public'::regnamespace) then
    create type public.appointment_status as enum (
      'pending',
      'confirmed',
      'checked_in',
      'in_progress',
      'completed',
      'cancelled',
      'no_show'
    );
  end if;

  if not exists (select 1 from pg_type where typname = 'queue_session_status' and typnamespace = 'public'::regnamespace) then
    create type public.queue_session_status as enum ('open', 'paused', 'closed');
  end if;

  if not exists (select 1 from pg_type where typname = 'queue_ticket_status' and typnamespace = 'public'::regnamespace) then
    create type public.queue_ticket_status as enum (
      'waiting',
      'called',
      'serving',
      'completed',
      'skipped',
      'no_show',
      'cancelled'
    );
  end if;

  if not exists (select 1 from pg_type where typname = 'queue_source' and typnamespace = 'public'::regnamespace) then
    create type public.queue_source as enum (
      'walk_in_qr',
      'walk_in_online',
      'walk_in_desk',
      'appointment_checkin'
    );
  end if;

  if not exists (select 1 from pg_type where typname = 'notification_channel' and typnamespace = 'public'::regnamespace) then
    create type public.notification_channel as enum ('in_app', 'email');
  end if;

  if not exists (select 1 from pg_type where typname = 'outbox_status' and typnamespace = 'public'::regnamespace) then
    create type public.outbox_status as enum ('pending', 'processing', 'sent', 'failed');
  end if;
end $$;
