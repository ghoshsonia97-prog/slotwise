# Slotwise — Phase 1 Security Remediation Summary

- **Commit:** `9a3d2477a021674cecdab9737a1ea16049cf722a` (`security: harden booking passes and database function privileges`) on local branch `main` (not pushed).
- **Previous baseline:** `552f29b`
- **Production Supabase target:** `ebxsmlcukmywxjsvjuzi` (not modified in this phase).

## 1. Database Function Privilege Remediations

### Migration 15 — `20261220192550_restrict_rls_auto_enable_execution.sql`
- **SHA-256:** `c22085f1f393b8300e14a8326379420002a7227e0c94cf288d632cbde303f2d5`
- **Target:** `public.rls_auto_enable()` (`SECURITY DEFINER`, `SET search_path TO 'pg_catalog'`, owner `postgres`, bound to event trigger `ensure_rls`).
- **Action:** Idempotently revokes `EXECUTE` from `public`, `anon`, and `authenticated` when `pg_catalog.to_regprocedure('public.rls_auto_enable()') is not null`, leaving `postgres` and `service_role` intact and preserving `ensure_rls`.
- **Unit test:** `tests/unit/migration-15-rls-auto-enable.test.mjs`.

### Migration 16 — `20261220193804_restrict_private_trigger_function_execution.sql`
- **SHA-256:** `2ad67b5f38c7d7bec6c506016639affb478da317190446e6f722089d39724632`
- **Targets:**
  - `private.handle_new_user()` (`SECURITY DEFINER`, bound to `auth.users` trigger `on_auth_user_created`)
  - `private.on_business_created()` (`SECURITY DEFINER`, bound to `public.businesses` trigger `businesses_after_insert`)
  - `private.prevent_sole_owner_removal()` (`SECURITY DEFINER`, bound to `public.business_members` trigger `business_members_prevent_sole_owner_removal`)
  - `private.set_updated_at()` (`SECURITY INVOKER`, bound to `appointments`, `business_members`, `businesses`, `profiles`, `services`)
- **Action:** Idempotently revokes direct `EXECUTE` from `public`, `anon`, `authenticated`, and `service_role`, leaving `postgres` (`proacl = {postgres=X/postgres}`) while keeping `private` schema `USAGE` and `private.*` RLS helper grants untouched.
- **Unit test:** `tests/unit/migration-16-private-triggers.test.mjs`.

## 2. Application Security Remediations

### Booking-Pass SSR Rate Limiting & Caching Controls
- **Files:**
  - `src/lib/bookings/pass-rate-limit.ts`
  - `src/proxy.ts`
  - `src/app/bookings/[checkinToken]/page.tsx`
  - `src/app/api/v1/bookings/pass/[checkinToken]/route.ts`
  - `src/components/account/account-dashboard.tsx`
  - `src/components/storefront/booking-widget.tsx`
- **Changes:**
  - Consolidated booking-pass token validation (`/^[a-f0-9]{32,64}$/i`) and DB-backed IP rate limiting (`pass:ip-1m:<ipHash>`, 30 hits / 60s) via `resolveRequiredClientIp` and `enforceRateLimits`.
  - Applied rate limiting in `src/proxy.ts` before `/bookings` and `/bookings/[checkinToken]` rendering; malformed tokens rewrite to `/_not-found` with HTTP `404` after rate limiting.
  - Fails closed with HTTP `503` (`Cache-Control: no-store`) in production if a trusted client IP or rate-limit RPC cannot be verified, returns `429` + `Retry-After` + `Cache-Control: no-store` when exceeded without echoing tokens or database details, and marks valid `/bookings/*` responses `no-store`.
  - Added `await connection()` inside `BookingPassContent` to prevent static/PPR cross-user caching under `cacheComponents: true` and `prefetch={false}` on `/bookings/*` `<Link>` elements in account and confirmation views.

### Baseline HTTP Security Headers
- **Files:**
  - `src/lib/security/headers.ts`
  - `next.config.ts`
  - `src/proxy.ts`
- **Headers applied:**
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `X-Frame-Options: DENY`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()`
  - `Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'`
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains` (HTTPS requests only via `proxy.ts`, omitted on plain HTTP `localhost`).
- **CSP note:** Avoids unsafe `'unsafe-inline'` / `'unsafe-eval'` workarounds; strict `script-src` / `style-src` nonce CSP is deferred (see `docs/security/REMAINING_SECURITY_FINDINGS.md`).

### E2E Test Alignment
- `tests/e2e/phase-a2-appointment-status-protection.spec.ts`: re-publishes (`is_published: true`) alongside `status: "active"` after Migration 14A's suspension auto-unpublish check.
- `tests/e2e/migration11-publishing.spec.ts`: passes `caret: "initial"` in `saveShot()` to prevent Playwright screenshot style injection before hydration.

### Authentication & Authorization Protections
- **Password & auth validation (`src/schemas/auth.ts`, `src/components/auth/*`):** 8–72 character password bounds enforced consistently across signup and password reset, with safe client error messaging and zero false claims regarding leaked-password screening.
- **Open-redirect prevention (`src/app/auth/callback/route.ts`, `src/lib/auth/redirect.ts`):** `sanitizeNextPath` enforces strict relative paths and rejects `//`, `/\\`, and control characters.
- **Privileged access boundaries (`src/lib/auth/guards.ts`, `src/lib/supabase/admin.ts`, `src/lib/auth/cron.ts`):**
  - Platform admin checks inspect trusted `user.app_metadata?.platform_role === "admin"`, never user-editable `user_metadata`.
  - Business APIs enforce UUID validation (`uuidSchema`) and active business membership/ownership via `requireApiBusinessAccess`.
  - `createSupabaseAdminClient()` and `SUPABASE_SECRET_KEY` (with legacy `SUPABASE_SERVICE_ROLE_KEY` fallback) remain strictly server-only.
  - Cron endpoints enforce `CRON_SECRET` Bearer comparison using `crypto.timingSafeEqual`.
  - API routes sanitize database errors instead of exposing raw PostgreSQL error details.

## 3. Local Verification Results

- `git diff --check`: PASS (exit 0)
- `npm run typecheck`: PASS (`tsc --noEmit` exit 0)
- `npm run lint`: PASS (`eslint` exit 0)
- `node --test tests/unit/*.test.mjs`: PASS (`23/23` tests passing, `0` failed, `0` skipped)
- `SLOTWISE_TURBOPACK_WORKER_THREADS=1 npm run build`: PASS (`30/30` App Router routes)
- `supabase db reset --local --yes`: PASS (`17/17` migrations replayed cleanly on PG 17)
- `supabase db lint --local`: PASS (`No schema errors found`)
- `tests/sql/phase_1b2_isolated_pg_tests.sql`: PASS (`ALL_PHASE_1B2_ISOLATED_SQL_TESTS_PASSED`)
- `tests/sql/phase_1b2_two_session_concurrency.sh`: PASS (`ALL TWO-SESSION CONCURRENCY CHECKS PASSED`)
- Local Next.js server + Playwright E2E against `127.0.0.1:54321`: PASS (`4/4` Chromium specs + live Auth signup trigger, booking conflict `409`, SSR pass `200`/`404`/`429`/`no-store`, security headers, HSTS conditional behavior, protected routes, and `CRON_SECRET`).

## 4. Environment & Release Status
- **Staging:** Ready in code/migrations; hosted staging deployment blocked pending provisioning of a separate staging Supabase project and linked Vercel staging environment.
- **Production:** Migrations 15 and 16 are pending explicit production authorization (`ebxsmlcukmywxjsvjuzi` still runs Migrations `01–14B`).
