# Product Requirements Document (PRD): Slotwise

**Version:** 1.0  
**Status:** Planning / Pre-Implementation  
**Product:** Slotwise — Multi-Tenant Appointment Booking & Real-Time Queue Management Platform  

---

## 1. Executive Summary

Slotwise is a traditional, deterministic, multi-tenant web platform that enables service-based businesses (clinics, salons, government service centers, repair desks, consulting offices) to manage scheduled appointments and live walk-in queues in one unified system.

Slotwise prioritizes operational clarity, strict data isolation, reliable concurrency control (zero double-bookings), and sub-second queue synchronization across customer mobile devices, staff workstations, and lobby display screens.

### Non-Goals & Strict Constraints (per `AGENTS.md`)
- **No AI / ML / LLM / Chatbot features:** Wait-time estimates, slot availability, analytics, and notifications use deterministic algorithms and SQL aggregations—never predictive ML models or conversational bots.
- **No fake production data:** All dashboards, queue boards, and reports reflect real database state or explicit empty states.
- **No generic SaaS bloat or decorative UI:** Minimalist warm-ivory, forest-green, and charcoal design focused on speed and task completion.
- **No non-functional UI controls:** Every visible button, filter, and link must map to an implemented workflow.

---

## 2. Target Personas & User Roles

| Role | Scope | Primary Goals |
| :--- | :--- | :--- |
| **Customer** | Cross-tenant (public booking) + own bookings/tickets | Discover a business via link/QR, book an appointment without conflicts, join a live walk-in queue, check in via QR code, track queue position in real time, reschedule/cancel within policy. |
| **Staff Member** | Single business (assigned services & schedule) | View daily agenda, manage personal availability/breaks, check in customers, call next queue ticket, transition appointment/ticket states (`serving`, `completed`, `no_show`), view own utilization metrics. |
| **Business Owner** | Single business (full tenant admin) | Register and configure business profile, operating hours, holidays, services, and staff; manage all bookings and queues; generate/print QR check-in posters; inspect business analytics and audit logs. |
| **Platform Administrator** | Platform-wide (super-admin) | Review and approve/suspend new business registrations, manage global business categories, investigate abuse/disputes, monitor platform health and aggregate usage metrics. |

*(Note: A single authenticated user account may hold Customer bookings across multiple businesses while also belonging to one or more businesses as Staff or Owner.)*

---

## 3. Core Functional Requirements

### 3.1 User Authentication & Role-Based Access Control (RBAC)
- **FR-AUTH-01:** Users can register and sign in with email and password (plus optional email OTP / magic link) powered by Supabase Auth.
- **FR-AUTH-02:** Email verification is required before creating a business or receiving transactional notifications; password reset flow via signed email link.
- **FR-AUTH-03:** Guest/unauthenticated users can browse public business pages and view public lobby queue displays; booking an appointment or joining a queue supports either authenticated customer accounts or verified guest check-in with an opaque access token (configurable per business, defaulting to account or email/phone verification).
- **FR-AUTH-04:** Role enforcement is handled at the database layer via PostgreSQL Row Level Security (RLS) using tenant membership records (`business_members`) and server-verified `app_metadata` for Platform Admins (never `user_metadata`).
- **FR-AUTH-05:** Inactive or suspended staff members immediately lose access to tenant consoles.

### 3.2 Business Registration & Multi-Tenant Management
- **FR-BIZ-01:** Authenticated users can register a new business with: legal/display name, unique URL slug (`/b/[slug]`), category, timezone (IANA e.g. `Asia/Kolkata`, `America/New_York`), physical address, contact email/phone, and optional logo.
- **FR-BIZ-02:** Newly registered businesses enter `pending_verification` (or `active` depending on platform setting; default `pending_verification` until Platform Admin approval, with sandbox preview mode disabled for public search until approved).
- **FR-BIZ-03:** Business Owners can configure weekly operating hours (`business_hours`), holiday/closure dates (`business_closures`), booking lead time (e.g., min 1 hour ahead, max 60 days ahead), cancellation cutoff window (e.g., 4 hours before start), and queue settings (walk-in enabled/disabled, max daily queue size).
- **FR-BIZ-04:** Strict tenant isolation: no business owner or staff member can view, query, or mutate data belonging to another business.

### 3.3 Service Management
- **FR-SVC-01:** Business Owners can create, edit, reorder, and archive (soft-deactivate) services.
- **FR-SVC-02:** Each service defines: name, description, duration in minutes (e.g., 15, 30, 45, 60), pre/post buffer minutes, price (decimal currency + currency code, or free), mode (`appointment_only`, `queue_only`, `both`), and active status.
- **FR-SVC-03:** Services are explicitly linked to eligible staff members (`staff_services`). Only linked, active staff appear for scheduling that service.
- **FR-SVC-04:** Archiving a service hides it from new bookings/queue joins while preserving historical appointments and analytics accuracy.

### 3.4 Staff Management & Scheduling
- **FR-STF-01:** Business Owners can invite staff members by email (generating an expiring invitation token) and assign role (`owner` or `staff`), job title, and assigned services.
- **FR-STF-02:** Staff members (and Owners on their behalf) configure recurring weekly shift hours (`staff_schedules`) and one-off unavailability/breaks/leave (`staff_time_off`).
- **FR-STF-03:** A staff member's effective availability is the intersection of: `business_hours` (excluding `business_closures`), `staff_schedules`, minus `staff_time_off`, minus active `appointments`.
- **FR-STF-04:** Owners can deactivate a staff member, automatically blocking new bookings while flagging any upcoming assigned appointments for reassignment.

### 3.5 Appointment Scheduling & Conflict Prevention
- **FR-APT-01:** Customers select a business -> service -> optional preferred staff (or "First Available") -> date -> available time slot (displayed in business timezone with clear timezone label and user's local time hint).
- **FR-APT-02:** Slot availability is computed deterministically server-side in real time.
- **FR-APT-03:** **Zero Double Booking Guarantee:** Concurrent booking requests for the same staff member and overlapping `[start_time, end_time)` window MUST fail deterministically for the second request with a clear conflict error (`409 Conflict`) and prompt to pick another slot. Enforced via PostgreSQL transactional locking and a `btree_gist` exclusion constraint.
- **FR-APT-04:** Appointment status lifecycle:
  - `pending` (optional, if business requires approval or initial hold) -> `confirmed`
  - `confirmed` -> `checked_in` -> `in_progress` -> `completed`
  - `confirmed` / `pending` -> `cancelled` (by customer before cutoff, or by staff/owner anytime with reason)
  - `confirmed` / `checked_in` -> `no_show` (marked by staff after grace period)
- **FR-APT-05:** Customers and staff can reschedule an appointment atomically (creating/updating slot within a single database transaction so the old slot is only released if the new slot succeeds).
- **FR-APT-06:** Walk-in appointments or staff-created phone bookings use the exact same booking transaction and conflict constraints.

### 3.6 Real-Time Queue Management
- **FR-QUE-01:** Each business runs daily queue sessions (`queue_sessions`, scoped by date and optionally per service or unified desk) with human-readable sequential ticket codes (e.g., `A-001`, `A-002` or service prefix `C-014`).
- **FR-QUE-02:** Customers can enter a queue via:
  1. Checking in for a confirmed appointment (priority/scheduled lane or merged queue per business policy).
  2. Scanning the lobby QR code or using the public business page to take a walk-in ticket.
  3. Staff adding a walk-in customer at the reception desk.
- **FR-QUE-03:** Queue ticket lifecycle:
  - `waiting` -> `called` (assigned to a staff member / counter) -> `serving` -> `completed`
  - `waiting` / `called` -> `skipped` (re-queued or held briefly) / `no_show` / `cancelled`
- **FR-QUE-04:** **Real-Time Synchronization:** All connected clients (customer live ticket page, staff queue console, lobby TV display) receive status and position updates within < 1 second via Supabase Realtime, with automatic state resync on reconnect.
- **FR-QUE-05:** **Deterministic Wait Time Estimation:** Calculated purely from current queue depth ahead, number of active serving staff for that service, and the service's configured duration (or trailing 14-day median actual service duration from SQL)—never AI/ML.
- **FR-QUE-06:** **Lobby Display Mode:** Read-only, high-contrast full-screen route (`/b/[slug]/display`) showing "Now Serving" ticket numbers + counters/staff names and "Up Next" waiting list, privacy-safe (ticket numbers + first name/initial only if configured).
- **FR-QUE-07:** Staff actions: "Call Next", "Recall" (re-alert customer), "Start Serving", "Complete & Call Next", "Mark No-Show", "Pause Queue".

### 3.7 QR Code Check-In
- **FR-QR-01:** **Business Reception QR Poster:** Business Owners can view, download (SVG/PNG), and print a permanent signed reception QR code for their business (`/b/[slug]/check-in?k=<checkin_secret_token>`), with ability to rotate the secret token if abused.
- **FR-QR-02:** **Customer Pass QR Code:** Every confirmed appointment and queue ticket includes a unique QR code encoding an unguessable check-in token.
- **FR-QR-03:** **Two-Way Check-In Flows:**
  - *Self Check-In:* Customer scans the reception QR code on their phone -> Slotwise verifies token & business -> matches customer's upcoming appointment within the allowed check-in window (e.g., 30 min before to 15 min after start) OR offers one-tap walk-in queue join -> transitions appointment to `checked_in` and issues/links queue ticket.
  - *Staff Scan Check-In:* Staff opens browser camera scanner (or enters short booking code) in the Staff Console -> scans customer's booking QR -> verifies signature & time window -> marks `checked_in` immediately.
- **FR-QR-04:** Replay & Tamper Protection: QR tokens are high-entropy random/HMAC-signed identifiers; checking in an already `checked_in` or `completed` booking is idempotent and displays current status without duplicating tickets.

### 3.8 Notifications
- **FR-NOT-01:** Multi-channel notification pipeline with an in-app notification center (bell icon + unread count + action links) and transactional email delivery.
- **FR-NOT-02:** Core notification events:
  - Appointment confirmed / rescheduled / cancelled
  - Upcoming appointment reminder (e.g., 24 hours and 2 hours before start, processed via scheduled cron job)
  - Check-in confirmed
  - Queue ticket issued
  - Queue alert: "You are next in line" (threshold: 2 ahead) & "Your turn — proceed to counter/staff"
  - Staff invitation sent / accepted
  - Business verification approved / suspended
- **FR-NOT-03:** Notifications use a database outbox (`notifications` + `notification_deliveries`) with idempotency keys so duplicate emails/alerts are never sent on retries.
- **FR-NOT-04:** Users can configure email notification preferences (e.g., opt out of reminders while retaining mandatory security/booking receipts).

### 3.9 Analytics & Reporting
- **FR-ANA-01:** Business Owner Analytics Dashboard (using Recharts on clean cards, warm ivory/forest green palette):
  - KPI Summary: Total Appointments, Completed Rate, No-Show Rate, Walk-In Volume, Average Queue Wait Time, Revenue (sum of completed paid services).
  - Charts: Appointments by Day/Week (stacked bar: completed, cancelled, no-show), Peak Booking Hours (bar chart), Service Breakdown (horizontal bar), Average Wait Time Trend (line chart).
  - Staff Performance Table: Appointments served, average service duration vs. nominal duration, no-show count.
- **FR-ANA-02:** Staff Analytics View: Personal completed appointments, average service time, today's/weekly schedule load.
- **FR-ANA-03:** Platform Admin Analytics: Total active businesses, daily/monthly bookings platform-wide, queue tickets processed, top categories, pending approvals count.
- **FR-ANA-04:** Date range filtering (`7d`, `30d`, `90d`, custom range) and CSV export of appointments/summary metrics for business owners.
- **FR-ANA-05:** Zero synthetic data: New businesses display clean empty-state messaging ("No completed appointments in this period yet") rather than placeholder numbers.

---

## 4. Non-Functional Requirements

| Category | Requirement |
| :--- | :--- |
| **Security** | PostgreSQL RLS enabled on 100% of `public` tables; `service_role` key never exposed to client; strict Zod validation on all API inputs; CSRF protection via SameSite cookies; rate limiting on public booking/check-in endpoints. |
| **Concurrency & Integrity** | Zero double-booking under parallel load verified by automated concurrency tests; atomic queue ticket numbering via PostgreSQL sequences/locks. |
| **Performance** | Public business & booking page SSR/ISR < 300ms TTFB; slot calculation RPC < 100ms; queue state updates propagated < 1s; Lighthouse Performance & Accessibility >= 90. |
| **Responsiveness** | Mobile-first customer booking, QR check-in, and queue tracker (375px+); tablet/desktop staff console and owner dashboard (768px–1440px+); 16:9 lobby display view. |
| **Accessibility** | WCAG 2.1 AA contrast (charcoal `#1F2421` on warm ivory `#FAF8F4`, white on forest green `#1B4D3E`), keyboard-navigable modals/calendars/tables, ARIA live regions for queue position updates. |
| **Observability** | Structured server logging, audit trail table (`audit_logs`) for sensitive actions (role changes, cancellations, business suspensions), health check endpoint (`/api/health`). |

---

## 5. Design System & UX Direction

- **Palette:**
  - Canvas / Background: Warm Ivory (`#FAF8F4`), Elevated Surface (`#FFFFFF` / `#F3EFE6`)
  - Primary Accent: Forest Green (`#1B4D3E`, hover `#143A2F`, subtle tint `#E8F0EC`)
  - Typography: Charcoal (`#1F2421` primary, `#525B56` muted)
  - Borders: Warm Stone (`#E2DDD3`)
  - Semantic States: Success (`#1E6F4E`), Warning (`#B45309`), Destructive (`#B91C1C`), Info (`#1D4ED8`)
- **Visual Style:** Clean editorial/operational typography, crisp 1px borders, subtle flat shadows only where needed for popovers/dialogs, zero heavy gradients, zero glassmorphism/blur gimmicks.
- **Navigation Structure:**
  - Customer Portal: Top minimal header (Slotwise wordmark, My Bookings, Account) + clean booking/queue flow.
  - Business / Staff Console: Collapsible left sidebar (Live Queue, Calendar/Appointments, Services, Staff, QR Check-In, Analytics, Settings) with instant business switcher if user belongs to multiple businesses.
  - Platform Admin Console: Dedicated `/admin` layout (Businesses, Categories, Platform Metrics, Audit Logs).

---

## 6. Success Criteria for Launch (MVP)
1. A business owner can register, get approved, add services & staff, and print a reception QR code in under 10 minutes.
2. Two customers attempting to book the exact same staff slot simultaneously never produce a double booking.
3. A walk-in customer scans the reception QR code, receives a ticket, and sees their position update live without refreshing when staff calls the next customer.
4. All tenant boundaries pass automated RLS security tests (Customer A cannot read Customer B's bookings; Business A cannot read/mutate Business B's data).
5. End-to-end build passes TypeScript strict mode, linting, and Chrome DevTools mobile/desktop responsive checks.
