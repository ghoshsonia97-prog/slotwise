# System Architecture: Slotwise

**Version:** 1.0  
**Target Stack:** Next.js (App Router), TypeScript, Tailwind CSS, shadcn/ui, Recharts, Supabase (PostgreSQL, Auth, Realtime, Storage), Vercel  

---

## 1. Architectural Principles

1. **Database as Source of Truth & Security Boundary:** All business invariants (double-booking prevention, atomic queue numbering, tenant isolation) are enforced inside PostgreSQL via constraints, transactions/RPCs, and Row Level Security (RLS)—not merely in frontend or API middleware.
2. **Deterministic Traditional Software:** Zero AI/ML/LLM dependencies. Slot generation, wait-time estimation, and analytics are deterministic calculations.
3. **Server-First Next.js App Router:** Leverage Server Components for initial page loads, SEO-friendly public business pages (`/b/[slug]`), and authenticated data fetching via `@supabase/ssr`. Use Route Handlers (`/api/...`) and Server Actions for validated mutations.
4. **Clear Separation of Concerns:**
   - `src/app/` — Routing, layouts, pages, API Route Handlers
   - `src/lib/supabase/` — Browser client, Server SSR client, Admin service client (strictly server-only)
   - `src/lib/domain/` — Pure TypeScript domain logic (slot math, wait-time formula, QR token signing/verification, timezone helpers)
   - `src/lib/validators/` — Shared Zod schemas for request/form validation
   - `src/components/` — Modular UI components (`ui/` from shadcn, feature-specific modules)

---

## 2. High-Level System Diagram

```
+-------------------------------------------------------------------+
|                         CLIENT INTERFACES                         |
|  - Customer Web / Mobile (/b/[slug], /bookings, /queue/[token])   |
|  - Business & Staff Console (/dashboard/*)                        |
|  - Lobby TV Display (/b/[slug]/display)                           |
|  - Platform Admin Console (/admin/*)                              |
+-----------------+----------------------------------+--------------+
                  | HTTPS (SSR + JSON API)           | WSS (Supabase Realtime)
                  v                                  v
+---------------------------------+    +----------------------------+
|     Next.js App on Vercel       |    |     Supabase Realtime      |
|  - Middleware (Session refresh) |    |  - Postgres Changes        |
|  - Server Components            |    |  - Scoped Business Channels|
|  - Route Handlers (/api/v1/*)   |    +-------------+--------------+
|  - Zod Validation & Rate Limit  |                  ^
+--------+---------------+--------+                  | WAL Stream
         |               |                           |
         |               | Email/Cron                |
         v               v                           |
+----------------+  +------------------+    +--------+--------------+
| Supabase Auth  |  | Transactional    |    |  Supabase PostgreSQL  |
| - JWT Cookies  |  | Email Provider   |    |  - Relational Schema  |
| - app_metadata |  | (Resend / SMTP)  |    |  - Exclusion Constr.  |
+--------+-------+  +------------------+    |  - Transactional RPCs |
         |                                  |  - Row Level Security |
         +--------------------------------->|  - Audit & Outbox     |
                                            +-----------------------+
                                                     ^
                                                     |
                                            +--------+--------------+
                                            |   Supabase Storage    |
                                            |  - Business Logos     |
                                            |  - User Avatars       |
                                            +-----------------------+
```

---

## 3. Authentication, Session & RBAC Architecture

### 3.1 Session Management (`@supabase/ssr`)
- **Cookie-based SSR Auth:** Next.js middleware refreshes Supabase Auth tokens on every request using `@supabase/ssr` (`createServerClient`), ensuring Server Components and Route Handlers always read verified sessions via `supabase.auth.getUser()` (never trusting unverified `getSession()` on the server).
- **Key Isolation:**
  - `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (or anon key) are safe for client use.
  - `SUPABASE_SERVICE_ROLE_KEY` is strictly server-only, never prefixed with `NEXT_PUBLIC_`, and used only in trusted server contexts where bypassing RLS is explicitly required (e.g., background reminder cron jobs, processing verified webhook/outbox deliveries, or looking up opaque guest check-in tokens via controlled RPCs).

### 3.2 Multi-Tenant Role Model
1. **Platform Administrator:**
   - Stored in Supabase `auth.users.raw_app_meta_data` as `{ "platform_role": "admin" }`.
   - **Critical Security Rule:** Never check `user_metadata` (`raw_user_meta_data`) for authorization because users can modify their own `user_metadata`. Only `app_metadata` (editable exclusively via `service_role` / Supabase dashboard) or protected database tables are trusted.
2. **Business Owner & Staff Member:**
   - Stored in `public.business_members` (`business_id`, `user_id`, `role` in `'owner' | 'staff'`, `is_active`).
   - Supports a user working at or owning multiple businesses cleanly.
   - Active business context is driven by URL (`/dashboard/[businessId]/...` or cookie/selected workspace) and verified on every query by RLS.
3. **Customer:**
   - Any authenticated user (`auth.uid()`) querying their own `appointments`, `queue_tickets`, and `notifications`, plus controlled guest token access for QR check-in / live queue tracking.

---

## 4. Core Domain Subsystems

### 4.1 Deterministic Slot Availability & Double-Booking Prevention
Availability is never pre-materialized into millions of empty slot rows. Instead:
1. **Read Path (Slot Discovery):**
   - Inputs: `business_id`, `service_id`, optional `staff_id`, `target_date` (in business's IANA timezone).
   - PostgreSQL RPC / domain service loads:
     - Service `duration_minutes`, `buffer_before_minutes`, `buffer_after_minutes`
     - Business `business_hours` & `business_closures` for `target_date`
     - Eligible active staff (`staff_services` + `business_members.is_active`)
     - Each staff member's `staff_schedules` and overlapping `staff_time_off`
     - Existing active `appointments` (`status IN ('pending', 'confirmed', 'checked_in', 'in_progress')`)
   - Computes discrete candidate start times (e.g., every 15 or 30 minutes per business `slot_interval_minutes`) where `[start - buffer_before, end + buffer_after)` fits inside shift hours and does not intersect any time-off or active appointment.
2. **Write Path (Atomic Booking):**
   - Executed inside a single PostgreSQL RPC (`book_appointment(...)`):
     - Acquires a transaction-scoped advisory lock (`pg_advisory_xact_lock`) keyed on `(staff_id, date)` (or locks candidate staff rows `FOR UPDATE` if "First Available" was chosen).
     - Re-validates business hours, closures, staff shift, and time-off inside the transaction.
     - Inserts into `appointments` with effective blocked range `[blocked_start, blocked_end)` (including buffers).
     - **Database Backstop:** A `btree_gist` exclusion constraint on `appointments` rejects any overlapping active appointment for the same `staff_id`, guaranteeing 0% double-booking even if an external script or bug bypasses the RPC check.

### 4.2 Real-Time Queue Synchronization Architecture
- **Authoritative State in PostgreSQL:**
  - `queue_sessions`: One active session per `(business_id, session_date)` (created lazily or explicitly when opening the day's queue). Holds `last_ticket_seq` updated atomically via `UPDATE ... SET last_ticket_seq = last_ticket_seq + 1 RETURNING last_ticket_seq` so ticket numbers (`A-001`, `A-002`) never collide.
  - `queue_tickets`: Individual customer tickets with `status`, `position_hint`, `called_at`, `serving_started_at`, `completed_at`, `assigned_staff_id`.
- **Realtime Sync Strategy (Zero PII Leakage):**
  - **Staff Console (`/dashboard/[businessId]/queue`):** Authenticated business members subscribe via Supabase Realtime `postgres_changes` filtered by `business_id=eq.<id>` on `queue_tickets` and `queue_sessions` (enforced by `is_business_member(business_id)` RLS).
  - **Lobby Display (`/b/[slug]/display`) & Customer Live Tracker (`/queue/[publicToken]`):** Because `anon` has zero direct `SELECT` RLS access to `queue_tickets` (protecting customer emails, phones, and tokens), public screens never rely on `postgres_changes` on `queue_tickets`. Instead, every queue-mutating API route sends a lightweight **Supabase Realtime HTTP Broadcast** (`channel.httpSend(...)` from serverless Vercel handlers without opening persistent WebSockets) on `queue:business:<business_id>` containing only a sanitized signal (`{ type, sessionId, updatedAt }`). Clients react by fetching `GET /api/v1/businesses/[slug]/queue/public` or `GET /api/v1/queue/tickets/[publicToken]`.
  - **Resilience:** On WebSocket reconnect (`SUBSCRIBED` event after disconnect) or browser tab visibility change (`visibilitychange`), plus a low-frequency 30-second fallback poll on public displays, the client immediately reconciles state via REST/GET.
- **Deterministic Wait-Time Estimation:**
  - For a waiting ticket at position $N$ (number of active `waiting` tickets ahead for the same service/pool):
    $$\text{Estimated Wait (min)} = \left\lceil \frac{\sum_{i=1}^{N} \text{effective\_duration}_i}{\max(1, \text{active\_staff\_count})} \right\rceil + \text{remaining\_current\_service\_min}$$
  - `effective_duration` defaults to the service's configured `duration_minutes`, or the trailing 14-day SQL median of actual `(completed_at - serving_started_at)` when at least 10 samples exist. Zero ML/AI.

### 4.3 QR Code Check-In Security Architecture
- **Two QR Types:**
  1. **Business Reception QR:** Encodes `https://<domain>/b/<slug>/check-in?t=<business_checkin_token>`. The `business_checkin_token` is a 24-byte URL-safe random secret stored in `business_secrets.checkin_secret` (isolated in an owner-only RLS table) and rotatable on demand. Scanning proves physical presence at the reception desk.
  2. **Appointment / Ticket Pass QR:** Encodes an opaque HMAC-SHA256 signed payload or 128-bit random `checkin_token` stored on `appointments.checkin_token` / `queue_tickets.public_token`.
- **QR Rendering:** Generated deterministically in SVG/Canvas using a standard TypeScript QR library (`qrcode`)—no external QR API calls that leak tokens.
- **Check-In Rules:**
  - Time window check: Appointment must be `confirmed` and `now()` within `[start_time - checkin_window_before_min, start_time + checkin_grace_after_min]`.
  - Idempotency: Repeated scans of an already `checked_in` appointment return HTTP `200` with current ticket details rather than creating a second queue ticket.

### 4.4 Notification & Scheduled Jobs Architecture
- **Transactional Outbox Pattern:**
  - Every state transition (`book_appointment`, `cancel_appointment`, `call_next_ticket`, `invite_staff`) inserts rows into `notifications` (for in-app bell) and `notification_outbox` (for email delivery) inside the **same database transaction** as the domain change.
  - An idempotency key (e.g., `apt_reminder_24h:<appointment_id>`) guarantees no duplicate alerts.
- **Delivery Execution:**
  - Immediate triggers: Next.js API route / background worker flushes pending outbox items via transactional email API (e.g., Resend) using a server-only API key.
  - Scheduled reminders (24h and 2h before appointments) & stale-session cleanup: Triggered by Vercel Cron (`/api/cron/reminders`, `/api/cron/queue-cleanup`) secured with `CRON_SECRET` Bearer token validation.

### 4.5 Analytics Architecture
- All analytics queries run against PostgreSQL aggregate RPCs and `WITH (security_invoker = true)` views (PostgreSQL 15+ standard so RLS is never bypassed by views).
- Time-series grouping uses `date_trunc(..., timezone)` in the business's configured IANA timezone so daily charts match the business's local calendar day.
- Frontend renders charts via Recharts with responsive containers, accessible tooltips, and warm ivory / forest green / charcoal styling.

---

## 5. Next.js Route Map

| Route | Access | Purpose |
| :--- | :--- | :--- |
| `/` | Public | Minimalist landing page, business directory/search (approved businesses), sign-in/get-started CTAs |
| `/auth/login`, `/auth/signup`, `/auth/reset` | Public | Supabase Auth flows |
| `/b/[slug]` | Public | Business storefront: info, hours, services, "Book Appointment" & "Join Queue" |
| `/b/[slug]/book` | Public / Customer | Step-by-step appointment scheduler (Service -> Staff -> Slot -> Confirm) |
| `/b/[slug]/check-in` | Public / Customer | QR check-in landing (from reception QR scan) |
| `/b/[slug]/display` | Public (Kiosk) | Full-screen live lobby queue display |
| `/queue/[publicToken]` | Public (Token) | Live customer queue tracker & wait-time countdown |
| `/account` | Customer | My upcoming/past appointments, active queue passes, notification preferences |
| `/onboarding` | Authenticated | Register a new business or accept a staff invite |
| `/dashboard` | Owner / Staff | Tenant workspace selector / active business redirect |
| `/dashboard/[businessId]/queue` | Owner / Staff | Live queue management desk (Call next, serving, walk-in add, QR scanner) |
| `/dashboard/[businessId]/appointments` | Owner / Staff | Day/week calendar & appointment list, manual booking, reschedule/cancel |
| `/dashboard/[businessId]/services` | Owner | Service catalog CRUD & staff assignment |
| `/dashboard/[businessId]/staff` | Owner / Staff | Staff directory, invites, weekly shifts, time-off |
| `/dashboard/[businessId]/qr` | Owner | Printable reception QR poster generator & secret rotation |
| `/dashboard/[businessId]/analytics` | Owner / Staff | Recharts operational & utilization analytics + CSV export |
| `/dashboard/[businessId]/settings` | Owner | Business profile, hours, closures, booking/queue policies |
| `/admin` | Platform Admin | Business approvals, suspension controls, categories, platform metrics, audit logs |

---

## 6. Deployment, Environment & Security Controls

- **Hosting:** Vercel (Preview deployments per PR, Production on `main`).
- **Database & Auth:** Supabase Cloud (PostgreSQL 15+). Serverless Next.js API routes and Server Components communicate via `@supabase/supabase-js` / `@supabase/ssr` over Supabase's pooled PostgREST HTTP gateway (avoiding serverless TCP connection exhaustion), while CLI migrations use the direct connection.
- **Timezone Standardization:** All instants are stored as UTC `timestamptz`; business local calendar dates (`session_date`, `closure_date`) and recurring hours (`time`) are converted using the business's IANA `timezone` (`date-fns-tz` in TypeScript and `AT TIME ZONE` in PostgreSQL) for DST safety.
- **Environment Variables:**
  - Public: `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
  - Server-Only Secrets: `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `CRON_SECRET`, `QR_HMAC_SECRET`
- **Migration Workflow:** Versioned SQL migrations under `supabase/migrations/` managed via Supabase CLI, verified with `supabase db advisors` before production rollout.
- **Rate Limiting:** Protect public endpoints (`POST /api/v1/bookings`, `POST /api/v1/queue/join`, `POST /api/v1/check-in`) using a deterministic PostgreSQL sliding-window rate limiter (`private.rate_limit_buckets`) keyed on client IP + target slug/token (requiring zero external cache infrastructure for MVP).
