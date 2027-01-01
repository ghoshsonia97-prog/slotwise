# Slotwise — Razorpay Partner OAuth & Production Readiness Runbook

## 1. Selected Payment Business Model

**Hybrid Platform with Razorpay Partner OAuth and Direct Merchant Payments:**
- Slotwise coordinates bookings, holds, verification, webhooks, and refunds server-side.
- Each business connects its own eligible Razorpay merchant account via **Technology Partner OAuth 2.0** (`https://auth.razorpay.com/authorize` + `POST https://auth.razorpay.com/token`).
- Server-side merchant API calls (`POST /v1/orders`, `GET /v1/orders/:id`, `GET /v1/payments/:id`, `POST /v1/payments/:id/refund`, `GET /v1/payments/:id/refunds`) authenticate using the merchant's decrypted OAuth `access_token` (`Authorization: Bearer <ACCESS_TOKEN>`).
- Browser Razorpay Standard Checkout receives ONLY the merchant's `public_token` (`"key": publicToken`) and `order_id` — never `access_token`, `refresh_token`, or `client_secret`.
- Slotwise does not pool, hold, or escrow customer funds.

### Mandatory External Dependencies & Approvals
1. **Razorpay Partner Program & KYC:** Register as a Razorpay Partner and complete Partner KYC.
2. **Technology Partner Account Type:** Confirm account type is **Technology Partner** (default accounts are often Service Partners; contact Razorpay Partner Support if conversion is required).
3. **Partner OAuth Application:** Create Development and Production applications in Razorpay Dashboard -> Partners -> Applications, registering exact callback URLs:
   - Staging: `https://slotwise-staging.vercel.app/api/v1/payments/oauth/callback`
   - Production: `https://<production-domain>/api/v1/payments/oauth/callback`
4. **Webhook Endpoints & Events:** Register HTTPS webhook URLs (`https://slotwise-staging.vercel.app/api/v1/webhooks/razorpay` and production equivalent) subscribing to:
   - `payment.captured`
   - `order.paid`
   - `payment.failed`
   - `refund.processed`
   - `refund.failed`
   - `account.app.authorization_revoked`
5. **Token Refresh & Rotation:** Razorpay OAuth refresh tokens rotate on use (`POST https://auth.razorpay.com/token` with `grant_type=refresh_token`); `oauth-service.ts` persists both rotated tokens atomically under AES-256-GCM encryption bound to `business_id` AAD.

---

## 2. Database Migration Readiness (Staging Applied; Production Pending)

Original drafts preserved untouched in `supabase/drafts/`:
- `supabase/drafts/20261213150512_migration_12a_payment_enums_v5.sql`
- `supabase/drafts/20261213151313_migration_12b_razorpay_payments_v4.sql`
- `supabase/drafts/20261222000001_migration_12a_payment_enums_v6.sql`
- `supabase/drafts/20261222000002_migration_12b_razorpay_payments_v5.sql`
- `supabase/drafts/20261228000001_guest_checkout_cancel_capability.sql`
- `supabase/drafts/20261228000002_harden_legacy_table_grants.sql`
- `supabase/drafts/20261228000003_harden_legacy_sequence_grants.sql`

**Staging Status (`osnbqmlbvivqtsnwtlla`):**
- Payment, SaaS, and post-audit hardening migrations are **applied to staging only** (`31/31` canonical migrations in `supabase/migrations/` at verified staging baseline `f44715bcd12b1c5b26b843a374ede75517e01709` / `dpl_FU73kFGBcJR3kaE3DCYEtsgdp33x`, with `20270101201110` pending Git commit):
  - `20261223212849_payment_enums.sql` (12A v6)
  - `20261223213215_razorpay_payments.sql` (12B v5)
  - `20261224190646_saas_subscriptions_and_referrals.sql`
  - `20261224190752_saas_security_and_lifecycle_hardening.sql`
  - `20261225192758_atomic_invoice_cancellation_rpc.sql`
  - `20261225222347_align_reschedule_appointment_rules.sql`
  - `20261227190145_harden_payment_and_referral_rls.sql`
  - `20261227215707_guest_checkout_cancel_capability.sql`
  - `20261227215730_harden_legacy_table_grants.sql`
  - `20261227221114_harden_legacy_sequence_grants.sql`
  - `20261231093117_harden_pending_billing_interval.sql`
  - `20261231111915_harden_publishing_entitlements_and_expiry.sql`
  - `20261231184943_fix_request_subscription_plan_change_void_metadata.sql`
  - `20270101201110_add_fk_indexes_and_consolidate_plan_rls.sql`
- Payment functionality remains **disabled** (`RAZORPAY_PAYMENTS_ENABLED=false`, `SUBSCRIPTION_BILLING_ENABLED=false`).
- Razorpay Partner Sandbox transactions (OAuth connection, checkout, cancellation, webhook delivery, and refunds) remain **blocked / pending** until Sandbox credentials and enablement authorization are provided.

**Production Status (`ebxsmlcukmywxjsvjuzi`):**
- **No payment, SaaS, or post-14B hardening migrations (`16` pending: `20261220192550` through `20270101201110`) have been applied to production.** Production remains untouched at `15/31` migrations (`20261212100611` through `20261219220657`).

**Required Production Promotion Order (when separately authorized):**
1. Take logical `pg_dump -Fc` backup outside repository before applying DDL.
2. Promote and apply **12A (v6)** first as its own committed migration (required before referencing `pending_payment` or `refund_partially_processed` in DDL/indexes/functions due to PostgreSQL `SQLSTATE 55P04`), followed sequentially by **12B (v5)** and the later canonical hardening migrations in `supabase/migrations/`.
3. Regenerate/verify `src/types/database.ts` against schema updates if needed.
4. Keep `RAZORPAY_PAYMENTS_ENABLED=false` until Sandbox QA completes and production Partner credentials + `RAZORPAY_TOKEN_ENCRYPTION_KEY` are verified.

**Rollback / Recovery Strategy:**
- Before enabling `RAZORPAY_PAYMENTS_ENABLED=true`, set `RAZORPAY_PAYMENTS_ENABLED=false` to immediately fail closed all payment/OAuth/webhook endpoints without DDL rollback.
- Database rollback restores from pre-migration `pg_dump -Fc` backup (PostgreSQL enum values added via `ALTER TYPE ... ADD VALUE` cannot be dropped without type recreation).

---

## 3. Environment Variable Checklist

### Public (Client-Safe via `src/schemas/env.ts`)
- `NEXT_PUBLIC_APP_URL`
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`

### Server-Only (`src/schemas/server-env.ts` — NEVER expose to client bundles)
- `SUPABASE_SECRET_KEY`
- `RESEND_API_KEY`
- `RESEND_FROM_EMAIL`
- `EMAIL_ISOLATION_MODE` (`suppress` | `redirect` | `allowlist` on non-production; `off` only in live production)
- `EMAIL_QA_ALLOWLIST` (required when mode is `allowlist`)
- `EMAIL_QA_REDIRECT_TO` (required when mode is `redirect`)
- `EMAIL_PRODUCTION_SENDER` (fail-closed guardrail blocking production sender usage in isolated environments)
- `CRON_SECRET`
- `QR_HMAC_SECRET`
- `RAZORPAY_PAYMENTS_ENABLED` (`"false"` until migrations + partner credentials are active)
- `SUBSCRIPTION_BILLING_ENABLED` (`"false"` until subscription billing launch is authorized)
- `RAZORPAY_PARTNER_CLIENT_ID`
- `RAZORPAY_PARTNER_CLIENT_SECRET`
- `RAZORPAY_OAUTH_REDIRECT_URI`
- `RAZORPAY_OAUTH_STATE_SECRET` (>= 16 chars random secret for HMAC OAuth CSRF state)
- `RAZORPAY_WEBHOOK_SECRET`
- `RAZORPAY_TOKEN_ENCRYPTION_KEY` (32-byte hex or base64 key for AES-256-GCM token storage)
- `RAZORPAY_HOLD_MINUTES` (integer `5..30`, default `10`)

---

## 4. Remaining Pre-Launch Non-Payment Items
1. **Live Resend Email Routing QA (`Pending / Blocked`):** Auth `EMAIL_ISOLATION_MODE=suppress` short-circuiting (`f947637`) and `6/6` mocked isolation unit tests (`f44715b`) are verified; live Resend domain verification/routing (`redirect` / `allowlist`) and `QR_HMAC_SECRET` live delivery QA on `slotwise-staging` remain **pending** dedicated Resend domain/sender confirmation and authorization.
2. **Completed Staging Acceptance Checks (Through `f44715b`):**
   - Platform Admin live staging acceptance (`338f126`, `/admin` `SaaS & Plans`, hidden QA plan visibility) — **completed**.
   - Business Owner Pass 1–2 live acceptance (`f2ef55c`, cross-business `403`, `/admin` `403`, `Cache-Control: private, no-store`) — **completed**.
   - Team Management React `#418` hydration fix (`85351eb`) & latest staging deploy smoke QA (`f44715b` / `dpl_FU73kFGBcJR3kaE3DCYEtsgdp33x`) — **completed** (`0` console/hydration/network errors).
3. **Multi-Staff Invitations & Member Management APIs (Implemented):** Owner-controlled `staff_invites` routes and atomic quota-enforcing RPC `accept_staff_invite_with_quota()` are implemented and verified (`business_members` direct inserts remain blocked at DB level).
4. **Public Legal & Onboarding Copy Finalization:** Replace all `(Draft)` and `[TO BE CONFIRMED]` placeholders across `/about`, `/contact`, `/privacy`, `/terms`, `/refund-policy`, `/cancellation-policy`, pricing disclosures, and `docs/razorpay-technology-partner-onboarding.md`.
5. **Leaked-Password Protection (`password_hibp_enabled`):** Currently `false` on both staging and production Supabase (`Free` plan); enabling HIBP leaked-password checks requires Supabase Pro+ plan at production launch.
