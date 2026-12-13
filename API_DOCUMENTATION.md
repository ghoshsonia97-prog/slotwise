# API Documentation: Slotwise

**Base Path:** `/api/v1`  
**Protocol:** HTTPS + JSON (Next.js App Router Route Handlers)  
**Validation:** Zod schemas on all request bodies & query params  
**Auth:** Supabase Auth HTTP-only session cookies (`@supabase/ssr`) or `CRON_SECRET` Bearer header for scheduled jobs  

---

## 1. Standard Conventions

### 1.1 Response Envelope
All endpoints return a consistent JSON structure:

**Success (`200` / `201`):**
```json
{
  "data": { ... },
  "meta": { "requestId": "req_..." }
}
```

**Error (`4xx` / `5xx`):**
```json
{
  "error": {
    "code": "SLOT_CONFLICT",
    "message": "The selected time slot is no longer available.",
    "details": {}
  }
}
```

### 1.2 Standard HTTP Status Codes
- `200 OK` / `201 Created` — Success
- `400 Bad Request` — Validation error (Zod schema failure)
- `401 Unauthorized` — Missing or invalid session
- `403 Forbidden` — Authenticated user lacks tenant role or ownership
- `404 Not Found` — Resource does not exist or hidden by tenant boundary
- `409 Conflict` — Double-booking conflict, duplicate slug, or invalid state transition
- `422 Unprocessable Entity` — Business policy violation (e.g., past cancellation cutoff, outside check-in window)
- `429 Too Many Requests` — Rate limit exceeded
- `500 Internal Server Error` — Unexpected server error (stack traces never leaked)

---

## 2. Health & Discovery

### `GET /api/health`
- **Auth:** Public
- **Purpose:** Database & service liveness check for Vercel/monitoring.
- **Response (`200`):** `{ "data": { "status": "ok", "timestamp": "2026-12-12T09:00:00Z" } }`

### `GET /api/v1/businesses`
- **Auth:** Public
- **Query Params:** `q` (search string), `category` (category slug), `city`, `page`, `limit` (max 50)
- **Purpose:** Lists `active` businesses for the public directory.
- **Response (`200`):** Paginated list of public business summaries + categories.

### `GET /api/v1/businesses/[slug]`
- **Auth:** Public
- **Purpose:** Returns public business profile, `business_hours`, upcoming `business_closures`, active `services`, and active public staff display profiles.

---

## 3. Authentication & Profile

*(Sign-up, sign-in, password reset, and OAuth/OTP callbacks are handled via Supabase Auth + `/auth/callback` route exchanging PKCE codes for SSR session cookies.)*

### `GET /api/v1/me`
- **Auth:** Authenticated
- **Response (`200`):** Current user's `profile`, `platform_role` (if admin), and list of `business_members` memberships (`businessId`, `businessName`, `slug`, `role`, `isActive`).

### `PATCH /api/v1/me`
- **Auth:** Authenticated
- **Body:** `{ "fullName"?: string, "phone"?: string, "preferredTimezone"?: string, "emailRemindersEnabled"?: boolean }`
- **Purpose:** Updates current user's profile preferences.

### `GET /api/v1/me/notifications`
- **Auth:** Authenticated
- **Query Params:** `unreadOnly` (boolean), `limit`
- **Purpose:** Fetches user's in-app notifications.

### `PATCH /api/v1/me/notifications/[id]/read`
- **Auth:** Authenticated
- **Purpose:** Marks a single notification (or `id = "all"`) as read.

---

## 4. Business Onboarding & Tenant Settings

### `POST /api/v1/businesses`
- **Auth:** Authenticated (verified email required)
- **Body:**
  ```json
  {
    "name": "Cedar & Pine Clinic",
    "slug": "cedar-pine-clinic",
    "categoryId": "uuid",
    "timezone": "America/New_York",
    "addressLine1": "120 Main St",
    "city": "Boston",
    "phone": "+16175550100",
    "email": "desk@cedarpine.example"
  }
  ```
- **Behavior:** Creates business (`status: pending_verification`), adds creator to `business_members` with `role: 'owner'`, seeds default `business_hours`, creates `business_secrets`, logs audit event.
- **Errors:** `409 SLUG_TAKEN` if slug exists.

### `GET /api/v1/businesses/[businessId]/overview`
- **Auth:** Business Member
- **Purpose:** Returns business summary, membership, category, appointment counts (`totalAppointments`, `upcomingAppointments`, `completedAppointments`, `cancelledAppointments`), active service count, upcoming appointment previews, and operating hours.

### `GET /api/v1/businesses/[businessId]/settings`
- **Auth:** Business Member (`staff` reads operational config; `owner` reads full settings)
- **Purpose:** Returns business profile, policies, `business_hours`, `business_closures`, and active `categories`.

### `PATCH /api/v1/businesses/[businessId]/settings`
- **Auth:** Business Owner (`role = 'owner'`)
- **Body:** Business profile fields + verified-only booking/queue policies (`slotIntervalMinutes`, `minBookingNoticeMinutes`, `maxBookingAdvanceDays`, `cancellationCutoffMinutes`, `checkinWindowBeforeMinutes`, `checkinGraceAfterMinutes`, `walkInQueueEnabled`, `prioritizeCheckedInAppointments`, `maxDailyQueueSize`, `requireAccountForBooking`, `autoConfirmBookings`).

### `POST /api/v1/businesses/[businessId]/media`
- **Auth:** Business Owner
- **Purpose:** Validates uploaded image (`<= 2MB`, PNG/JPEG/WebP) with `kind` (`"logo"` or `"cover"`), stores in `business-logos/<businessId>/<kind>.<ext>`, and updates `businesses.logo_url` or `businesses.cover_image_url`.

### `PUT /api/v1/businesses/[businessId]/hours`
- **Auth:** Business Owner
- **Body:** `{ "hours": [{ "dayOfWeek": 0..6, "isClosed": boolean, "openTime": "09:00", "closeTime": "17:00" }] }`

### `POST /api/v1/businesses/[businessId]/closures` & `DELETE /api/v1/businesses/[businessId]/closures/[closureId]`
- **Auth:** Business Owner
- **Body (POST):** `{ "closureDate": "2026-12-25", "reason": "Holiday" }`

---

## 5. Services & Staff Management

### `GET /api/v1/businesses/[businessId]/services`
- **Auth:** Business Member (sees all including archived) or Public (sees active only via public endpoint)

### `POST /api/v1/businesses/[businessId]/services`
- **Auth:** Business Owner
- **Body:** `{ "name": string, "description"?: string, "durationMinutes": number, "bufferBeforeMinutes"?: number, "bufferAfterMinutes"?: number, "price": number, "currency": string, "mode": "appointment_only" | "queue_only" | "both", "queuePrefix": string, "staffIds": string[] }`

### `PATCH /api/v1/businesses/[businessId]/services/[serviceId]`
- **Auth:** Business Owner
- **Purpose:** Updates service fields, `isActive` status, or `staffIds` assignment.

### `GET /api/v1/businesses/[businessId]/staff`
- **Auth:** Business Member
- **Purpose:** Lists business members (`role`, `isActive`, `counterLabel`, assigned services), weekly `staff_schedules`, upcoming `staff_time_off`, and pending `staff_invites` (visible to Owner).

### `POST /api/v1/businesses/[businessId]/staff/invites`
- **Auth:** Business Owner
- **Body:** `{ "email": string, "role": "staff" | "owner" }`
- **Behavior:** Creates `staff_invites` record (72h expiry), enqueues invite email via `notification_outbox`.

### `DELETE /api/v1/businesses/[businessId]/staff/invites/[inviteId]`
- **Auth:** Business Owner
- **Purpose:** Revokes a pending staff invitation.

### `GET /api/v1/invites/[token]` & `POST /api/v1/invites/accept`
- **Auth:** `GET` Public (token-verified preview of business name & role); `POST` Authenticated (verified JWT email must match invited email)
- **Body (POST):** `{ "token": string }`
- **Behavior:** Validates token hash & expiry, adds user to `business_members`, marks invite `accepted`.

### `PATCH /api/v1/businesses/[businessId]/staff/[staffId]`
- **Auth:** Business Owner (or Staff updating own `isAcceptingQueue` / `counterLabel` if permitted)
- **Body:** `{ "role"?: "owner" | "staff", "displayName"?: string, "jobTitle"?: string, "counterLabel"?: string, "isActive"?: boolean, "isAcceptingQueue"?: boolean, "serviceIds"?: string[] }`
- **Guard:** Cannot deactivate or demote the sole active `owner`.

### `PUT /api/v1/businesses/[businessId]/staff/[staffId]/schedule`
- **Auth:** Business Owner or Target Staff Member
- **Body:** `{ "shifts": [{ "dayOfWeek": 0..6, "startTime": "09:00", "endTime": "13:00" }] }`

### `POST /api/v1/businesses/[businessId]/staff/[staffId]/time-off` & `DELETE .../[timeOffId]`
- **Auth:** Business Owner or Target Staff Member
- **Body (POST):** `{ "startAt": "ISO8601", "endAt": "ISO8601", "reason"?: string }`

---

## 6. Availability & Appointments

### `GET /api/v1/businesses/[businessId]/availability`
- **Auth:** Public (`[businessId]` accepts either a business `slug` or `uuid`)
- **Query Params:** `serviceId` (required), `date` (`YYYY-MM-DD` in business timezone, required), `staffId` (optional; omit for "First Available")
- **Response (`200`):**
  ```json
  {
    "data": {
      "date": "2026-12-15",
      "timezone": "America/New_York",
      "slots": [
        {
          "startAt": "2026-12-15T14:00:00Z",
          "endAt": "2026-12-15T14:30:00Z",
          "availableStaffIds": ["uuid-1", "uuid-2"]
        }
      ]
    }
  }
  ```

### `POST /api/v1/bookings`
- **Auth:** Authenticated (or Public if business sets `require_account_for_booking = false`, subject to rate limit)
- **Body:**
  ```json
  {
    "businessId": "uuid",
    "serviceId": "uuid",
    "staffId": "uuid-or-null",
    "startAt": "2026-12-15T14:00:00Z",
    "customerName": "Alex Rivera",
    "customerEmail": "alex@example.com",
    "customerPhone": "+16175550199",
    "notes": "First visit"
  }
  ```
- **Behavior:** Calls transactional `book_appointment` RPC. If `staffId` is null, atomically picks an available eligible staff member. Enforces `appointments_no_staff_overlap`.
- **Response (`201`):** Appointment object with `bookingCode`, `checkinToken` (for pass QR), status `confirmed`.
- **Errors:** `409 SLOT_CONFLICT` if taken concurrently.

### `GET /api/v1/bookings/pass/[checkinToken]` & `POST /api/v1/bookings/pass/[checkinToken]/cancel`
- **Auth:** Public (possessor of unguessable `checkinToken` issued on booking confirmation — supports guest bookings when `require_account_for_booking = false`)
- **Behavior:** Returns sanitized appointment pass summary (business, service, time, `bookingCode`, status) or cancels within `cancellation_cutoff_minutes`.

### `GET /api/v1/appointments`
- **Auth:** Authenticated
- **Query Params:** `scope` (`customer` | `business`), `businessId` (required if `business`), `from`, `to`, `status`, `staffId`, `page`, `limit` (max 100)
- **Behavior:** Returns paginated customer's own appointments OR business appointments (enforced by RLS).

### `GET /api/v1/appointments/[appointmentId]`
- **Auth:** Customer (owner of appointment) or Business Member
- **Purpose:** Returns full appointment detail, pass `checkinToken`, and linked queue ticket (if checked in).

### `POST /api/v1/appointments/[appointmentId]/reschedule`
- **Auth:** Customer (owner of appointment, respecting `cancellation_cutoff_minutes`) or Business Member
- **Body:** `{ "startAt": "ISO8601", "staffId"?: "uuid" }`
- **Behavior:** Atomic `reschedule_appointment` transaction; returns `409 SLOT_CONFLICT` on collision without losing original appointment.

### `POST /api/v1/appointments/[appointmentId]/cancel`
- **Auth:** Customer (before cutoff) or Business Member (anytime)
- **Body:** `{ "reason"?: string }`

### `GET /api/v1/businesses/[businessId]/appointments`
- **Auth:** Business Member
- **Query Params:** `filter` (`all` | `upcoming` | `pending` | `confirmed` | `completed` | `cancelled` | `no_show`), `date` (`YYYY-MM-DD` in business timezone, optional)
- **Purpose:** Returns matching business bookings and status summary counts (`totalAppointments`, `upcomingAppointments`, `pendingAppointments`, `completedAppointments`, `cancelledAppointments`).

### `PATCH /api/v1/businesses/[businessId]/appointments/[appointmentId]/status`
- **Auth:** Business Member (`active` verified businesses only)
- **Body:** `{ "status": "confirmed" | "checked_in" | "in_progress" | "completed" | "cancelled" | "no_show", "cancellationReason"?: string }`
- **Behavior:** Accepts or rejects pending booking requests, checks in/starts/completes appointments, cancels bookings with reason, and records `audit_logs`.

---

## 7. Real-Time Queue & QR Check-In

### `GET /api/v1/businesses/[businessId]/queue`
- **Auth:** Business Member
- **Query Params:** `date` (defaults to business's today)
- **Purpose:** Returns full live queue ledger for the Staff Queue Console (session status, active `waiting`/`called`/`serving` tickets, customer contact details, deterministic wait estimates, and recent completed/no-show tickets).

### `GET /api/v1/businesses/[slug]/queue/public`
- **Auth:** Public
- **Purpose:** Returns sanitized lobby display state (session status, "Now Serving" ticket numbers + staff counter labels, "Up Next" ticket numbers, estimated wait per service). Contains zero customer emails/phones/full names.

### `POST /api/v1/businesses/[businessId]/queue/join`
- **Auth:** Public (if walk-in online allowed, rate-limited) or Authenticated or Business Member (walk-in desk)
- **Body:**
  ```json
  {
    "serviceId": "uuid",
    "customerName": "Alex Rivera",
    "customerEmail": "alex@example.com",
    "customerPhone": "+16175550199",
    "source": "walk_in_online" | "walk_in_qr" | "walk_in_desk",
    "checkinSecret": "optional-required-for-walk_in_qr"
  }
  ```
- **Response (`201`):** Ticket object (`ticketNumber`, `publicToken`, `positionAhead`, `estimatedWaitMinutes`).

### `GET /api/v1/queue/tickets/[publicToken]`
- **Auth:** Public (possessor of unguessable `publicToken`)
- **Purpose:** Returns live ticket status, current position ahead, deterministic wait estimate, and counter/staff name when `called`/`serving`.

### `POST /api/v1/queue/tickets/[publicToken]/cancel`
- **Auth:** Public (`publicToken`) or Authenticated customer
- **Purpose:** Customer leaves the queue voluntarily.

### `POST /api/v1/businesses/[businessId]/queue/call-next`
- **Auth:** Business Member
- **Body:** `{ "serviceId"?: "uuid", "staffId"?: "uuid" }`
- **Behavior:** Atomically locks and transitions the highest-priority `waiting` ticket to `called` (and assigns `assigned_staff_id`), emits `queue_called` notification & outbox email, and fires Realtime Broadcast (`queue:business:<businessId>`).

### `POST /api/v1/businesses/[businessId]/queue/tickets/[ticketId]/recall`
- **Auth:** Business Member
- **Purpose:** Re-alerts a `called` customer (updates `called_at`, re-emits notification & Realtime Broadcast).

### `PATCH /api/v1/businesses/[businessId]/queue/tickets/[ticketId]/status`
- **Auth:** Business Member
- **Body:** `{ "status": "called" | "serving" | "completed" | "skipped" | "no_show" | "cancelled", "notes"?: string }`
- **Behavior:** Validates transition; if ticket is linked to an `appointment_id`, synchronizes appointment status (`serving` -> `in_progress`, `completed` -> `completed`, `no_show` -> `no_show`).

### `POST /api/v1/businesses/[businessId]/queue/session`
- **Auth:** Business Member
- **Body:** `{ "status": "open" | "paused" | "closed" }`

### `GET /api/v1/businesses/[businessId]/qr` & `POST /api/v1/businesses/[businessId]/qr/rotate`
- **Auth:** Business Owner
- **Purpose:** Retrieves current reception check-in URL/secret for poster printing, or rotates `business_secrets.checkin_secret`.

### `POST /api/v1/check-in`
- **Auth:** Public (token-verified) or Authenticated (customer or staff scanner)
- **Body (Customer Reception QR Scan):**
  ```json
  {
    "mode": "reception_qr",
    "businessSlug": "cedar-pine-clinic",
    "checkinSecret": "hex-secret",
    "bookingCodeOrEmail": "SW-49K2P"
  }
  ```
  **OR Body (Staff Scanning Customer Pass QR):**
  ```json
  {
    "mode": "booking_pass",
    "businessId": "uuid",
    "checkinToken": "hex-token"
  }
  ```
- **Behavior:** Verifies secret/token and check-in window, marks appointment `checked_in`, creates/returns linked `queue_ticket` (idempotent if already checked in).

---

## 8. Analytics & Exports

### `GET /api/v1/businesses/[businessId]/analytics`
- **Auth:** Business Member (`owner` sees full financial & staff breakdown; `staff` sees operational summary + personal metrics)
- **Query Params:** `from` (`YYYY-MM-DD`), `to` (`YYYY-MM-DD`), `serviceId` (optional)
- **Response (`200`):** KPI totals, daily series, hourly distribution, service breakdown, staff table (all real SQL aggregates).

### `GET /api/v1/businesses/[businessId]/analytics/export`
- **Auth:** Business Owner
- **Query Params:** `from`, `to`
- **Response (`200`):** `text/csv` attachment of appointments & queue metrics.

### `GET /api/v1/businesses/[businessId]/audit-logs`
- **Auth:** Business Owner
- **Query Params:** `page`, `limit` (max 100), `action`
- **Purpose:** Paginated audit trail of tenant-scoped administrative and operational events.

---

## 9. Platform Administration (`/api/v1/admin/*`)

*(All routes require `app_metadata.platform_role === 'admin'`.)*

- `GET /api/v1/admin/overview` — Platform-wide KPIs & pending approval queue.
- `GET /api/v1/admin/businesses` — Search/filter all businesses by `status`.
- `PATCH /api/v1/admin/businesses/[businessId]/status` — Body: `{ "status": "active" | "suspended" | "archived", "reason"?: string }`. Updates status, logs `audit_logs`, enqueues owner email.
- `POST /api/v1/admin/categories` / `PATCH /api/v1/admin/categories/[id]` — Manage global categories.
- `GET /api/v1/admin/audit-logs` — Paginated platform-wide audit log viewer.

---

## 10. Internal Cron Workers (`/api/cron/*`)

*(All routes reject requests missing `Authorization: Bearer ${CRON_SECRET}`.)*

- `POST /api/cron/reminders` — Runs every 15 minutes; finds confirmed appointments starting in ~24h or ~2h, inserts idempotent rows into `notifications` & `notification_outbox`, and dispatches pending emails.
- `POST /api/cron/outbox-flush` — Retries failed/pending `notification_outbox` deliveries with exponential backoff (max 5 attempts).
- `POST /api/cron/queue-cleanup` — Nightly job closing stale open `queue_sessions` from previous dates in each business's timezone.
