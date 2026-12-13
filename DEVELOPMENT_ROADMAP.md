# Development Roadmap: Slotwise

**Methodology:** Modular vertical slices per `AGENTS.md` — plan, build one module at a time, test every major feature, and resolve all errors before advancing.  
**Pre-Condition:** Approval of `PRD.md`, `ARCHITECTURE.md`, `DATABASE_SCHEMA.md`, `API_DOCUMENTATION.md`, and this roadmap before writing application code.

---

## Phase 1: Project Foundation, Design System & Supabase Core
**Goal:** Establish the Next.js + TypeScript + Tailwind + shadcn/ui workspace, warm ivory/forest green theme, Supabase SSR client wiring, and versioned database migrations.

- **Deliverables:**
  1. Initialize Next.js (App Router, TypeScript strict mode), Tailwind CSS, shadcn/ui, Lucide icons, and Recharts.
  2. Configure design tokens in `globals.css` / Tailwind theme: Warm Ivory (`#FAF8F4`), Forest Green (`#1B4D3E`), Charcoal (`#1F2421`), Warm Stone borders (`#E2DDD3`), typography scale, zero glassmorphism/excessive gradients.
  3. Configure Supabase project link, `.env.local` template (`.env.example`), and `src/lib/supabase/` (`client.ts`, `server.ts`, `admin.ts`, Next.js `middleware.ts` session refresh).
  4. Author initial SQL migrations in `supabase/migrations/`:
     - Extensions (`btree_gist`, `pgcrypto`), enums, core tables with composite tenant foreign keys, `private` schema helpers, guard triggers (`protect_business_admin_fields`, `on_business_created`, `handle_new_user`), `private.rate_limit_buckets`, all RLS policies, Storage buckets/policies, and `public_businesses` view.
     - Seed `categories` reference data only (no fake businesses/bookings).
  5. Run `supabase db advisors` / security checks to verify zero RLS gaps.
- **Verification Gate:** `npm run typecheck`, `npm run lint`, `/api/health` returns `200`, RLS automated verification confirms unauthenticated & cross-tenant isolation.

---

## Phase 2: Authentication, Profiles & Business Onboarding
**Goal:** Enable user registration/sign-in, profile management, business registration, and Platform Admin approval workflow.

- **Deliverables:**
  1. Auth UI pages (`/auth/login`, `/auth/signup`, `/auth/reset`, `/auth/callback`) with email/password + verification flow.
  2. Profile sync trigger (`auth.users` -> `public.profiles`) and `/account` profile preferences page.
  3. Business Registration wizard (`/onboarding`) with slug uniqueness validation, IANA timezone selector, category picker, and default hours setup.
  4. Platform Admin Console (`/admin`) gated by `app_metadata.platform_role === 'admin'`: view pending businesses, approve/suspend/archive businesses, manage categories, view audit logs.
  5. Public directory (`/`) and public storefront skeleton (`/b/[slug]`).
- **Verification Gate:** User signs up -> registers business (`pending_verification`) -> Admin approves -> business becomes publicly visible at `/b/[slug]`; non-admin receives `403` on `/admin`.

---

## Phase 3: Services, Staff Management & Scheduling Rules
**Goal:** Give Business Owners and Staff full control over services, working hours, closures, staff invitations, and individual schedules.

- **Deliverables:**
  1. Business Settings module (`/dashboard/[businessId]/settings`): profile editing, weekly `business_hours`, `business_closures`, booking/queue policies.
  2. Services CRUD (`/dashboard/[businessId]/services`): create/edit/archive services, durations, buffers, prices, mode (`appointment_only`, `queue_only`, `both`), queue prefixes.
  3. Staff Invitation & Management (`/dashboard/[businessId]/staff`): owner invites via email token, invite acceptance flow (`/onboarding?invite=...`), role management, service-to-staff assignment (`staff_services`), activation/deactivation with sole-owner safeguard.
  4. Staff Weekly Shifts (`staff_schedules`) & Time-Off (`staff_time_off`) editor.
- **Verification Gate:** Owner creates services, invites staff -> staff accepts invite -> configures shift & time-off -> only eligible active staff appear for each service.

---

## Phase 4: Appointment Scheduling & Zero Double-Booking Engine
**Goal:** Deliver deterministic slot computation, customer booking flow, business calendar console, and concurrency-safe conflict prevention.

- **Deliverables:**
  1. Pure domain slot computation engine (`src/lib/domain/availability.ts`) + `GET /api/v1/businesses/[slug]/availability` honoring timezones, buffers, closures, shifts, time-off, and existing appointments.
  2. PostgreSQL transactional RPCs: `book_appointment` and `reschedule_appointment` backed by `appointments_no_staff_overlap` (`btree_gist`).
  3. Customer Booking Flow (`/b/[slug]/book`): Service -> Staff (or First Available) -> Date & Slot -> Details -> Confirmation Pass with Booking Code & QR.
  4. Customer Bookings Portal (`/account`): View upcoming/past appointments, reschedule, cancel (enforcing cutoff window).
  5. Business/Staff Appointments Console (`/dashboard/[businessId]/appointments`): Day/week agenda view, manual desk booking, status transitions (`checked_in`, `in_progress`, `completed`, `no_show`, `cancelled`).
- **Verification Gate:** Integration concurrency test firing parallel `POST /api/v1/bookings` requests for the exact same staff & slot confirms **exactly 1 succeeds (`201`) and all others fail (`409`)**.

---

## Phase 5: Real-Time Queue Management & Lobby Display
**Goal:** Build synchronized walk-in and appointment queue operations across customer phones, staff desks, and lobby screens.

- **Deliverables:**
  1. Atomic `queue_sessions` & `issue_queue_ticket` / `advance_queue_ticket` RPCs (`FOR UPDATE SKIP LOCKED`).
  2. Deterministic wait-time calculator (`src/lib/domain/wait-time.ts`) using active staff count and service duration / trailing 14-day SQL median.
  3. Staff Live Queue Console (`/dashboard/[businessId]/queue`): Session controls (`open`/`paused`/`closed`), add walk-in, Call Next, Recall, Start Serving, Complete, Skip, No-Show (live `postgres_changes` + emits Realtime HTTP Broadcast on mutations).
  4. Customer Live Queue Tracker (`/queue/[publicToken]`): Real-time position, deterministic wait estimate, live status banner, leave queue action, auto-resync via Realtime Broadcast + sanitized REST fetch.
  5. Public Lobby Display (`/b/[slug]/display`): High-contrast full-screen TV view ("Now Serving" + "Up Next") synced via Realtime Broadcast + sanitized public queue endpoint (zero PII exposed).
- **Verification Gate:** Dual-browser Realtime test confirms staff clicking "Call Next" updates both the lobby display and customer's phone screen within < 1 second without manual refresh; parallel "Call Next" clicks never assign the same ticket twice.

---

## Phase 6: QR Code Check-In System
**Goal:** Implement physical reception QR check-in and staff-side customer pass scanning.

- **Deliverables:**
  1. Owner QR Center (`/dashboard/[businessId]/qr`): Printable reception poster (SVG/PDF print layout) encoding `/b/[slug]/check-in?t=<secret>` + secret rotation button.
  2. Customer Self Check-In Page (`/b/[slug]/check-in`): Validates reception secret, matches upcoming appointment in check-in window (with fallback to booking code / email lookup or one-tap walk-in queue join), transitions appointment to `checked_in` + issues linked queue ticket idempotently.
  3. Staff Browser QR Scanner (in Staff Console): Camera-based QR scanner (plus manual booking code fallback) verifying customer `checkinToken` via `POST /api/v1/check-in`.
- **Verification Gate:** Test both check-in flows, early/late window rejections (`422`), invalid/rotated secret rejection (`403`), and repeated-scan idempotency (`200` without duplicate queue tickets).

---

## Phase 7: Notifications & Scheduled Reminders
**Goal:** Deliver reliable in-app and email notifications with zero duplicate sends.

- **Deliverables:**
  1. Transactional email integration (e.g., Resend) + responsive HTML email templates (warm ivory/forest green styling) for booking confirmation, reschedule, cancellation, reminders, queue called, staff invite, business approval.
  2. In-app notification bell & drawer in navigation header (`notifications` table + Realtime subscription for unread badge).
  3. Outbox worker & Vercel Cron routes (`/api/cron/reminders`, `/api/cron/outbox-flush`, `/api/cron/queue-cleanup`) secured with `CRON_SECRET`.
- **Verification Gate:** Verify end-to-end email delivery in dev/staging, idempotency on repeated cron invocation, and opt-out respect for reminder emails.

---

## Phase 8: Analytics, Audit Trail & Hardening
**Goal:** Implement Recharts operational analytics, CSV exports, cross-browser/mobile verification, and production launch readiness.

- **Deliverables:**
  1. SQL analytics aggregate RPCs (`analytics_business_summary`, platform admin metrics).
  2. Business Analytics Dashboard (`/dashboard/[businessId]/analytics`) with Recharts: KPI cards, Appointment Volume stacked bar chart, Peak Hours bar chart, Service Breakdown, Wait Time trend line chart, Staff Utilization table, Date Range picker, CSV export.
  3. Business Owner Audit Log viewer in Settings + Platform Admin Audit Log viewer.
  4. Comprehensive QA & Hardening:
     - Chrome DevTools mobile (375px) and desktop (1440px) visual & accessibility audit (WCAG AA contrast, keyboard navigation, console error check).
     - Full RLS penetration test across all 4 roles (`anon`, Customer, Staff/Owner, Platform Admin).
     - Production environment checklist & Vercel deployment configuration.
- **Verification Gate:** All TypeScript, lint, unit, integration, RLS, and browser E2E checks pass with zero console errors, zero non-functional controls, and zero synthetic data.
