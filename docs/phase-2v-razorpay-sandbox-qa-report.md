# Slotwise — Phase 2V Controlled Razorpay Partner Sandbox Enablement & End-to-End QA Report (Staging Only)

**Report Date:** 2026-12-28 (`2026-12-28T09:13Z` / `14:43 IST`)
**Repository:** `slotwise` (`staging`)
**Branch / Baseline Commit:** `staging` @ `a45710b47a8aac496b260b836b0c5960e160184c`
**Staging Application URL:** `https://slotwise-staging.vercel.app`
**Staging Supabase Project:** `slotwise-staging` (`osnbqmlbvivqtsnwtlla`, PostgreSQL `17.12`, `ap-south-1`)
**Production Target:** `slotwise` (`ebxsmlcukmywxjsvjuzi` Supabase, `slotwise` Vercel, `main` branch — **strictly untouched**)
**Final Phase 2V Verdict:** **`BLOCKED`** *(for live Razorpay Partner Sandbox transactions & remote staging deployment until Owner provisions external Sandbox/Vercel credentials and authorizes staging deployment/flag enablement)*
**Pre-Enablement Engineering, Email Isolation & Mocked Verification Verdict:** **`PASS WITH LIMITATIONS`**

---

## Executive Summary

Phase 2V completed all authorized pre-enablement engineering, fresh staging database backup verification, centralized server-side email isolation hardening, automated mocked lifecycle regression testing, read-only database privilege/integrity audits, and live staging HTTP feature-flag verification without modifying staging data or touching production.

Actual live Razorpay Technology Partner Sandbox transactions (`OAuth connect`, real Checkout order creation, webhook delivery, live refund execution, and live Sandbox E2E UI traversal) are **explicitly classified as `BLOCKED`**, because:
1. Razorpay Partner Sandbox credentials (`RAZORPAY_PARTNER_CLIENT_ID`, `RAZORPAY_PARTNER_CLIENT_SECRET`, `RAZORPAY_OAUTH_REDIRECT_URI`, `RAZORPAY_OAUTH_STATE_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_TOKEN_ENCRYPTION_KEY`) are not provisioned in local `.env.local` and cannot be read or written on Vercel `slotwise-staging` (`prj_mGanuxUq4I43mZ1mt8gzi6XSucCT`) from the connected Vercel MCP token.
2. Per Phase 2V authorization rules, `RAZORPAY_PAYMENTS_ENABLED` and `SUBSCRIPTION_BILLING_ENABLED` remain `false`, no commit/push/deploy was executed, and no external email or financial mutation occurred.

---

## 1. Environment Verification Results

| Check | Target / Value | Result |
| :--- | :--- | :--- |
| Git active branch | `staging` | **PASS** |
| Local `staging` HEAD | `a45710b47a8aac496b260b836b0c5960e160184c` (`origin/staging` matches) | **PASS** |
| `main` / `origin/main` | `5b90059a08e5aaadaa71f70a6111ca12c3cfc023` / `d8870507a7769fe98f19b68af771039a43c68138` (untouched) | **PASS** |
| `.env.local` `NEXT_PUBLIC_SUPABASE_URL` | `https://osnbqmlbvivqtsnwtlla.supabase.co` | **PASS** |
| `.env.local` `RAZORPAY_PAYMENTS_ENABLED` | `false` | **PASS** |
| `.env.local` `SUBSCRIPTION_BILLING_ENABLED` | `false` | **PASS** |
| Staging `private.platform_config.storage_origin` | `https://osnbqmlbvivqtsnwtlla.supabase.co` | **PASS** |
| Staging applied migrations | `27` (latest: `20261227221114_harden_legacy_sequence_grants`) | **PASS** |
| Pre-existing local workspace state | Preserved `M docs/razorpay-partner-readiness.md`, untracked `docs/phase-2l..2p*.md`, and untracked `supabase/{.gitignore,README.md,config.jsonc,drafts/}` | **PASS** |

---

## 2. Pre-Enablement Readiness & Authorization Status

| Readiness Gate | Status | Notes |
| :--- | :--- | :--- |
| Fresh staging `pg_dump -Fc` backup after migration `27` | **READY** | Created & verified in Section 4 (`433cb551324cea3ba5e11e32be9a5c583ddd28f9922109090127049ed2840903`). |
| Mandatory centralized email isolation safeguard | **READY LOCALLY** | Implemented in `src/lib/email/resend.ts`, `src/lib/notifications/outbox.ts`, `src/schemas/server-env.ts`; pending staging deploy & Vercel env setup. |
| Razorpay Partner Sandbox app + secrets configured | **MISSING / BLOCKED** | No Sandbox credentials in `.env.local`; Vercel `slotwise-staging` inaccessible via MCP. |
| Owner authorization to set `RAZORPAY_PAYMENTS_ENABLED=true` on staging | **NOT REQUESTED / NOT GRANTED** | Per strict rules, flags remain `false`. |

---

## 3. Vercel Staging Environment Variable Audit

- **MCP Verification Result:** Querying Vercel MCP `get_project` for `prj_mGanuxUq4I43mZ1mt8gzi6XSucCT` (`slotwise-staging`) returned `HTTP 404 (not_found)` under the currently connected MCP scope (`team_qnA3NVCxDkYtcMYbLiTTpEmJ` exposes only production `slotwise`). The `vercel` CLI is also not installed locally.
- **Required Owner Action:** In Vercel Dashboard -> Project `slotwise-staging` -> Settings -> Environment Variables (Preview / Staging only), verify or configure the following variables before enabling Sandbox payments:

| Variable | Recommended Staging Sandbox Value / Rule | Security Note |
| :--- | :--- | :--- |
| `RAZORPAY_PAYMENTS_ENABLED` | Keep `false` until commit/deploy + Sandbox creds + explicit enablement authorization (`true` only during controlled Sandbox QA window) | Feature flag |
| `SUBSCRIPTION_BILLING_ENABLED` | Keep `false` throughout Phase 2V | Feature flag |
| `RAZORPAY_PARTNER_CLIENT_ID` | Sandbox-only Partner OAuth Client ID | Test credential |
| `RAZORPAY_PARTNER_CLIENT_SECRET` | Sandbox-only Partner OAuth Client Secret | Server secret |
| `RAZORPAY_OAUTH_REDIRECT_URI` | `https://slotwise-staging.vercel.app/api/v1/payments/oauth/callback` | Exact HTTPS callback |
| `RAZORPAY_OAUTH_STATE_SECRET` | `>= 16` chars random secret (`openssl rand -hex 32`) | Distinct from prod |
| `RAZORPAY_WEBHOOK_SECRET` | Sandbox-only webhook HMAC secret configured in Razorpay Sandbox dashboard | Distinct from prod |
| `RAZORPAY_TOKEN_ENCRYPTION_KEY` | 32-byte AES-256 key (64 hex chars or 44-char base64 via `openssl rand -hex 32`) | Distinct from prod |
| `RAZORPAY_HOLD_MINUTES` | Optional integer `5..30` (default `15`) | Hold TTL |
| `EMAIL_ISOLATION_MODE` | **`allowlist`**, **`redirect`**, or **`suppress`** (never `off` on staging) | Fail-closed safeguard |
| `EMAIL_QA_ALLOWLIST` | Comma-separated QA test addresses / `@qa-domain` (required when mode is `allowlist`) | Strictly QA mailboxes |
| `EMAIL_QA_REDIRECT_TO` | Single QA sink inbox (required when mode is `redirect`) | Must differ from prod sender |
| `EMAIL_PRODUCTION_SENDER` | Exact production sender email (e.g. `noreply@slotwise.app`) so staging fails closed if accidentally paired with production sender | Guardrail |

---

## 4. Pre-Test Staging Database Backup Details

A fresh staging-only PostgreSQL backup covering all **27 applied migrations** (including Phase 2P guest cancel / grant hardening and Phase 2S sequence ACL hardening) was created without modifying or overwriting historical backups:

| Attribute | Verified Value |
| :--- | :--- |
| **Backup File Path** | `~/Backups/slotwise/staging/slotwise-staging-osnbqmlbvivqtsnwtlla-20261228T091155Z.dump` |
| **Creation Timestamp** | `2026-12-28T09:11:55Z` (`2026-12-28 14:41:55 IST`) |
| **File Size** | `970,746` bytes (`948K`) |
| **SHA-256 Checksum** | `433cb551324cea3ba5e11e32be9a5c583ddd28f9922109090127049ed2840903` |
| **Source / Client Versions** | Server `PostgreSQL 17.12` -> Client `pg_dump 19.0` (`-Fc`, `PGSSLMODE=require`, `aws-1-ap-south-1.pooler.supabase.com:5432`, user `postgres.osnbqmlbvivqtsnwtlla`) |
| **Archive Verification (`pg_restore --list`)** | Valid custom archive; **`1,467` TOC entries** (`1,475` list lines); **`0`** occurrences of production project ref `ebxsmlcukmywxjsvjuzi` |
| **Restore Verification Scope** | **Archive readability verified (`pg_restore --list`); full local database restore test NOT performed in Phase 2V.** |
| **Preserved Prior Backups** | `slotwise-staging-osnbqmlbvivqtsnwtlla-20261227T215120Z.dump` (`963,990` bytes) and `~/Backups/slotwise/osnbqmlbvivqtsnwtlla/*` untouched |

---

## 5. Staging Razorpay Partner Sandbox App Configuration Summary

- **Status:** **`BLOCKED / NOT PROVISIONED`**
- **Owner Checklist Required Before Sandbox Live Testing:**
  1. Register/open the Razorpay **Sandbox** Partner OAuth App under the Technology Partner Sandbox account.
  2. Configure exact Redirect URI: `https://slotwise-staging.vercel.app/api/v1/payments/oauth/callback`.
  3. Confirm OAuth scopes cover merchant account reading, Orders API, Payments API, and Refunds API.
  4. Configure Razorpay Sandbox webhook endpoint `https://slotwise-staging.vercel.app/api/v1/webhooks/razorpay` for events:
     - `payment.captured`
     - `order.paid`
     - `payment.failed`
     - `refund.processed`
     - `refund.failed`
     - `account.app.authorization_revoked`
  5. Confirm Razorpay merchant test account KYC/payment methods allow Checkout & Refunds in Sandbox.

---

## 6. Merchant OAuth Connection & Disconnection Results

- **Live Staging Sandbox Result:** **`BLOCKED`** (`RAZORPAY_PAYMENTS_ENABLED=false` and Partner Sandbox OAuth credentials not provisioned).
- **Automated / Mocked Verification (`PASS`):**
  - Existing regression coverage in `tests/unit/phase-2g-rls-and-oauth.test.mjs`, `tests/unit/razorpay-payments-readiness.test.mjs`, and `tests/unit/staff-financial-isolation.test.mjs` verifies Owner-only OAuth connect/disconnect enforcement (`401`/`403` before admin client creation), open-redirect prevention on `returnTo`, AES-256-GCM token encryption with `businessId` AAD binding, single-use state signature verification, concurrent refresh recovery, and 400/401 revocation error marking.

---

## 7. Payment Flag Enablement Timing & Scope

- `RAZORPAY_PAYMENTS_ENABLED` was **NOT enabled** (`false` preserved locally and `503` observed on live staging).
- `SUBSCRIPTION_BILLING_ENABLED` was **NOT enabled** (`false` preserved locally).
- **Requirement before enabling on staging:** Owner must (a) review & deploy Phase 2V email isolation hardening, (b) set staging `EMAIL_ISOLATION_MODE` + QA allowlist/redirect/suppress in Vercel, (c) configure Sandbox Razorpay credentials in Vercel, and (d) explicitly authorize enabling `RAZORPAY_PAYMENTS_ENABLED=true` on staging only.

---

## 8. Test Catalog & Data Setup Details

- **Staging Database Baseline (Read-Only Verified via Supabase MCP on `osnbqmlbvivqtsnwtlla`):**
  - `public.businesses`: `1`
  - `public.appointments`: `5`
  - `public.payment_orders`: `0`
  - `public.payment_refund_attempts`: `0`
  - `public.payment_webhook_events`: `0`
  - `public.business_payment_accounts`: `0`
  - `public.notification_outbox`: `20`
  - `public.notification_delivery_logs`: `100`
- No synthetic Sandbox businesses, services, customers, or payment rows were inserted into staging.

---

## 9. Checkout Order Creation Results

- **Live Staging Sandbox Result:** **`BLOCKED`** (feature flag disabled; live `POST https://slotwise-staging.vercel.app/api/v1/payments/checkout` returned HTTP `503` as expected).
- **Automated / Mocked Verification (`PASS`):**
  - `reserve_appointment_for_payment`, idempotent hold reuse (`reused_order`), already-paid protection, amount-subunit calculation, and guest cancel capability binding pass across mocked suites (`razorpay-payments-readiness.test.mjs`, `phase-2l-guest-cancel-and-hardening.test.mjs`, `phase-2n-pre-migration-hardening.test.mjs`).

---

## 10. Payment Verification & Confirmation Results

- **Live Staging Sandbox Result:** **`BLOCKED`** (live `POST https://slotwise-staging.vercel.app/api/v1/payments/verify` returned HTTP `503`).
- **Automated / Mocked Verification (`PASS`):**
  - `tests/unit/phase-2v-email-isolation-and-sandbox-qa.test.mjs` and `tests/unit/razorpay-payments-readiness.test.mjs` verify timing-safe HMAC-SHA256 `verifyRazorpayCheckoutSignature` validation, rejection of tampered signatures, `order_id` and `amount`/`currency` validation against `payment_orders`, and `confirm_paid_appointment` handling.

---

## 11. Payment Failure Handling Results

- **Live Staging Sandbox Result:** **`BLOCKED`** (no Sandbox checkout/webhook traffic executed).
- **Automated / Mocked Verification (`PASS`):**
  - Verified `payment.failed` handling in `webhook-service.ts` and `enqueuePaymentFailureAlert` -> `processNotificationOutbox` behavior under email isolation (`allowlist`, `redirect`, and `suppress`) in `tests/unit/phase-2v-email-isolation-and-sandbox-qa.test.mjs`.

---

## 12. Payment Cancellation Results

- **Live Staging Sandbox Result:** **`BLOCKED`** (live `POST https://slotwise-staging.vercel.app/api/v1/payments/cancel` returned HTTP `503`).
- **Automated / Mocked Verification (`PASS`):**
  - Verified guest cancel capability binding (`set_payment_order_cancel_token_hash`), single-use consumption (`consume_guest_cancel_and_release`), fail-closed rejection of missing/tampered/expired/replayed tokens, and cancellation email isolation behavior.

---

## 13. Webhook Verification & Deduplication Results

- **Live Staging Sandbox Result:** **`BLOCKED`** (live `POST https://slotwise-staging.vercel.app/api/v1/webhooks/razorpay` returned HTTP `503`).
- **Automated / Mocked Verification (`PASS`):**
  - Verified in `tests/unit/phase-2v-email-isolation-and-sandbox-qa.test.mjs` against `processRazorpayWebhook`:
    - Invalid `X-Razorpay-Signature`: HTTP `401` (`invalid_signature`), aborted before RPC/DB mutation.
    - Valid `payment.captured` event (`evt_sbx_1`): HTTP `200`, `outcome: "processed"`, `confirm_paid_appointment` & `complete_payment_webhook_event` executed.
    - Replayed identical event ID (`evt_sbx_1`): HTTP `200`, `deduplicated: true`, zero duplicate confirmation.
    - Conflicting payload digest on same event ID (`evt_sbx_1`, SQLSTATE `23505`): HTTP `409` (`digest_mismatch`).

---

## 14. Full & Partial Refund Results

- **Live Staging Sandbox Result:** **`BLOCKED`** (Owner refund UI/API disabled while `RAZORPAY_PAYMENTS_ENABLED=false`).
- **Automated / Mocked Verification (`PASS`):**
  - Verified in `tests/unit/phase-2v-email-isolation-and-sandbox-qa.test.mjs` and `tests/unit/razorpay-payments-readiness.test.mjs` against `initiateBusinessOrderRefund`:
    - Partial refund (`20000` subunits on `50000` order): `outcome: "processed"`, `providerRefundId: "rfnd_sbx_partial"`.
    - Cumulative excess refund (`75000` subunits): rejected cleanly with `outcome: "exceeds_refundable_balance"` before invoking Razorpay API.
    - Staff/Customer unauthorized access to Owner financial endpoints verified blocked (`403`) in `tests/unit/staff-financial-isolation.test.mjs`.

---

## 15. Booking Pass / Customer Account / Owner Dashboard Results

- Verified across existing unit/integration suites (`booking-pass-security.test.mjs`, `booking-pass-ssr-and-headers.test.mjs`, `authorization-guards.test.mjs`, `staff-financial-isolation.test.mjs`) that:
  - Booking pass API omits sensitive customer/financial secrets and emits `Cache-Control: private, no-store`.
  - Staff roles are strictly blocked from Owner billing pages (`307` redirect with `error=owner_required`) and Owner financial APIs (`403`).
- Live paid-booking end-to-end UI rendering on `https://slotwise-staging.vercel.app` remains **`BLOCKED`** until Sandbox payments are enabled.

---

## 16. Email & Notification Isolation Verification

### Implementation Summary (Centralized Fail-Closed Safeguard)
Implemented inside the shared server-only email delivery abstraction without modifying production direct-delivery behavior:
- **`src/schemas/server-env.ts`:** Added optional server-only schema fields `EMAIL_ISOLATION_MODE`, `EMAIL_QA_ALLOWLIST`, `EMAIL_QA_REDIRECT_TO`, and `EMAIL_PRODUCTION_SENDER`. Client env (`src/schemas/env.ts`) remains strictly isolated.
- **`src/lib/email/resend.ts`:**
  - Extended `SendTransactionalEmailInput` (`to: string | string[]`, optional `cc`, `bcc`, `replyTo`) and rejected malformed or CRLF-injected addresses before any policy check or HTTP call.
  - Added environment classification (`production` vs `non_production` via `NODE_ENV`, `VERCEL_ENV`, `SLOTWISE_ENV`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SUPABASE_URL`) that **fails closed** if `EMAIL_ISOLATION_MODE` is missing, invalid, or set to `off` in staging/preview/local/test runtimes.
  - Enforced **three safe non-production isolation modes**:
    1. `allowlist`: Validates exact emails and `@domain`/`*@domain` patterns from `EMAIL_QA_ALLOWLIST`. Blocks entire send permanently (`0` Resend HTTP calls) if ANY recipient in `to`, `cc`, or `bcc` is outside the allowlist, and strips non-allowlisted `replyTo`.
    2. `redirect`: Requires a valid `EMAIL_QA_REDIRECT_TO` (distinct from `EMAIL_PRODUCTION_SENDER`), strips all external `to`/`cc`/`bcc`/`replyTo` addresses from the Resend payload, prefixes `[QA REDIRECT]`, prepends masked original recipient count/notice, and delivers solely to `EMAIL_QA_REDIRECT_TO`.
    3. `suppress`: Never calls `https://api.resend.com/emails`; returns deterministic `ok: true, provider: "resend_isolated", suppressed: true` even when Resend credentials are absent.
  - Added **production-sender safeguard**: fails closed if `RESEND_FROM_EMAIL` resolves to the same address as `EMAIL_PRODUCTION_SENDER` while isolation is active.
  - Ensured zero secrets (`RESEND_API_KEY`, raw tokens, unmasked blocked addresses) appear in error messages or logs.
- **`src/lib/notifications/outbox.ts`:** Integrated `OutboxProcessSummary` (`suppressed`, `blocked`, `redirectedTo`, `blockedByIsolation`) and `markOutboxFailed` (`provider: "resend_isolated"`) cleanly with the existing Postgres `outbox_status` enum (`pending`, `processing`, `sent`, `failed`) so blocked rows terminate with `next_retry_at = null` and suppressed rows terminate safely without retries or external HTTP requests.

### Automated Coverage of All 14 Scenarios (`tests/unit/phase-2v-email-isolation-and-sandbox-qa.test.mjs`)

| # | Scenario | Verification Result |
| :--- | :--- | :--- |
| 1 | Allowed QA recipient (exact & `@domain`) | **PASS (Mocked)** |
| 2 | Non-allowed external recipient (`allowlist`) | **PASS (Mocked — blocked, 0 Resend HTTP calls)** |
| 3 | Multiple recipients (`to` array + `cc`/`bcc` + `redirect`) | **PASS (Mocked)** |
| 4 | CC / BCC smuggling rejection & stripping | **PASS (Mocked)** |
| 5 | Malformed & CRLF-injected email addresses | **PASS (Mocked — permanent rejection, 0 calls)** |
| 6 | Missing / invalid / `off` isolation config + production-sender safeguard + prod pass-through | **PASS (Mocked — fail closed in non-prod, prod intact)** |
| 7 | Resend unavailable (missing keys, HTTP 503, safe `suppress`) | **PASS (Mocked)** |
| 8 | Duplicate notification idempotency (`enqueueNotificationEvent`) | **PASS (Mocked)** |
| 9 | Retried notification (`attempts = 2`) isolation check | **PASS (Mocked)** |
| 10 | Payment success notifications (`booking_confirmed`) | **PASS (Mocked)** |
| 11 | Payment failure notification (`payment_failed`) | **PASS (Mocked)** |
| 12 | Booking cancellation (`booking_cancelled` & `owner_booking_cancelled`) | **PASS (Mocked)** |
| 13 | Refund processed & refund failed notifications | **PASS (Mocked)** |
| 14 | Appointment reminder (`appointment_reminder`) | **PASS (Mocked)** |

- **Limitation:** Live Vercel `slotwise-staging` has not yet been deployed with this new isolation code or configured with `EMAIL_ISOLATION_MODE` env vars.

---

## 17. Cleanup & Reconciliation Cron Verification

- **Database RPC ACLs:** Verified on staging `osnbqmlbvivqtsnwtlla` that `expire_unpaid_appointments` and `claim_notification_outbox` permit `EXECUTE` exclusively for `service_role` (`anon = false`, `authenticated = false`).
- **Code / Mock Check:** `expireUnpaidAppointmentsSafely` in `src/lib/payments/checkout-service.ts` tested in `phase-2v-email-isolation-and-sandbox-qa.test.mjs`.
- **Live Staging Cron Execution:** **`BLOCKED`** (cannot generate real unpaid hold rows while `RAZORPAY_PAYMENTS_ENABLED=false`).

---

## 18. Database & RLS Integrity Checks

Read-only SQL checks on `osnbqmlbvivqtsnwtlla`:
- **RLS Enabled:** `34/34` `public` tables have `rowsecurity = true`.
- **Sequence Privileges:** `audit_logs_id_seq`, `notification_delivery_logs_id_seq`, `notification_outbox_id_seq`, `notifications_id_seq` all report `anon_usage = false`, `auth_usage = false`, `svc_usage = true`.
- **Payment & Outbox RPC ACLs (`12` inspected functions):** All `12` (`reserve_appointment_for_payment`, `attach_provider_order`, `confirm_paid_appointment`, `release_unpaid_appointment`, `expire_unpaid_appointments`, `claim_payment_refund`, `record_payment_refund_outcome`, `begin_payment_webhook_event`, `complete_payment_webhook_event`, `set_payment_order_cancel_token_hash`, `consume_guest_cancel_and_release`, `claim_notification_outbox`) report `anon_exec = false`, `auth_exec = false`, `svc_exec = true`.
- **Referential / Tenant Consistency:** `0` orphan or business-mismatched `payment_orders`; `0` orphan or business-mismatched `payment_refund_attempts`.
- **Outbox Uniqueness:** `notification_outbox_idempotency_key_key` (`UNIQUE (idempotency_key)`) active; `outbox_status` enum = `["pending", "processing", "sent", "failed"]`.

---

## 19. Security & Regression Verification

- `node --test tests/unit/*.test.mjs`: **`100/100` passed** (`0` failed, `0` skipped; includes the 3 new Phase 2V test suites covering all 14 email isolation scenarios and mocked Razorpay Partner lifecycle checks).
- `npm run typecheck`: **PASS** (`tsc --noEmit`).
- `npm run lint`: **PASS** (`eslint`).
- `git diff --check`: **PASS**.
- `SLOTWISE_TURBOPACK_WORKER_THREADS=1 npm run build`: **PASS** (verified Next.js production build after final edits).
- **Live Staging HTTP Smoke Probes (`https://slotwise-staging.vercel.app`):**
  - `GET /` -> `200`
  - `GET /pricing` -> `200`
  - `GET /api/health` -> `200`
  - `GET /api/v1/plans` -> `200`
  - `POST /api/v1/payments/checkout` -> `503` (payments disabled)
  - `POST /api/v1/payments/cancel` -> `503` (payments disabled)
  - `POST /api/v1/payments/verify` -> `503` (payments disabled)
  - `POST /api/v1/webhooks/razorpay` -> `503` (payments disabled)

---

## 20. Issues Found & Severity

| ID | Finding | Severity | Status |
| :--- | :--- | :--- | :--- |
| **V-01** | Razorpay Partner Sandbox app credentials, OAuth redirect URL, token encryption key, state secret, and webhook secret are not provisioned in local env or confirmed on Vercel staging | **HIGH (External Blocker)** | **OPEN — Action by Owner** |
| **V-02** | Connected Vercel MCP lacks visibility/access to `slotwise-staging` (`prj_mGanuxUq4I43mZ1mt8gzi6XSucCT`), preventing automated remote env verification or deploy log inspection | **MEDIUM (Tooling Access Limit)** | **OPEN — Owner Dashboard Check** |
| **V-03** | Prior lack of server-side staging email isolation safeguard could allow accidental Resend deliveries to real email addresses if `RESEND_API_KEY` is configured on staging | **HIGH (Pre-Sandbox Safety Gap)** | **REMEDIATED LOCALLY** (pending deploy & Vercel env config) |

---

## 21. Cleanup Summary

- **Staging Database:** Zero synthetic test users, businesses, appointments, payment orders, refunds, or webhooks were created during Phase 2V; staging baseline counts (`1` business, `5` appointments, `0` payment rows) remain untouched.
- **Git Working Tree:** Only authorized local edits/files exist (`src/schemas/server-env.ts`, `src/lib/email/resend.ts`, `src/lib/notifications/outbox.ts`, `tests/unit/phase-2v-email-isolation-and-sandbox-qa.test.mjs`, `docs/phase-2v-razorpay-sandbox-qa-report.md`), alongside the preserved prior `M docs/razorpay-partner-readiness.md` and preserved untracked `docs/` and `supabase/` files. No commit, push, or deployment was executed.

---

## 22. Readiness Conclusion for Controlled Staging Activation vs. Production Promotion

1. **Controlled Staging Sandbox Activation:** **CONDITIONAL — BLOCKED ON EXTERNAL CREDENTIALS & OWNER AUTHORIZATION.**
   Codebase and staging Supabase schema (`27/27` migrations) are verified and ready once the Owner:
   - Reviews and authorizes commit/push/deploy of the Phase 2V Email Isolation changes to `staging` / `slotwise-staging`.
   - Sets `EMAIL_ISOLATION_MODE` (`allowlist` / `redirect` / `suppress`) + `EMAIL_PRODUCTION_SENDER` + QA allowlist/redirect env vars in Vercel `slotwise-staging`.
   - Provisions all Razorpay Partner Sandbox env vars (`RAZORPAY_PARTNER_*`, `RAZORPAY_OAUTH_*`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_TOKEN_ENCRYPTION_KEY`) in Vercel `slotwise-staging`.
   - Grants explicit Step 9 authorization to flip `RAZORPAY_PAYMENTS_ENABLED=true` on staging only and execute live Sandbox QA Steps 10–11.
2. **Production Promotion (`slotwise` / `ebxsmlcukmywxjsvjuzi`):** **NO-GO / STRICTLY BLOCKED.**
   Production remains untouched and must NOT be promoted until:
   - Live Staging Razorpay Partner Sandbox QA completes (`PASS`) and synthetic Sandbox test rows are cleaned/archived.
   - Pending production database migrations (`20261223212849` through `20261227221114`) are separately backed up, audited, approved, and applied cleanly.
   - Production Razorpay Technology Partner KYC/live credentials, `RESEND_*` domain verification, and `EMAIL_ISOLATION_MODE=off` (production only) are configured separately.
