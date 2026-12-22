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

## 2. Database Migration Readiness (NOT YET APPLIED)

Original drafts preserved untouched:
- `supabase/drafts/20261213150512_migration_12a_payment_enums_v5.sql`
- `supabase/drafts/20261213151313_migration_12b_razorpay_payments_v4.sql`

Revised deployment-ready drafts (fixing multi-step partial refunds, Migration 16 trigger ACL parity, and `reschedule_appointment` expired-hold reaping):
- `supabase/drafts/20261222000001_migration_12a_payment_enums_v6.sql`
- `supabase/drafts/20261222000002_migration_12b_razorpay_payments_v5.sql`

**Required Deployment Order (when separately authorized):**
1. Take logical `pg_dump -Fc` backup outside repository before applying DDL.
2. Promote and apply **12A (v6)** first as its own committed migration (required before referencing `pending_payment` or `refund_partially_processed` in DDL/indexes/functions due to PostgreSQL `SQLSTATE 55P04`).
3. Promote and apply **12B (v5)** second.
4. Regenerate `src/types/database.ts` via `supabase gen types typescript`.
5. Enable `RAZORPAY_PAYMENTS_ENABLED=true` on staging only after partner test credentials and `RAZORPAY_TOKEN_ENCRYPTION_KEY` are configured.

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
- `CRON_SECRET`
- `QR_HMAC_SECRET`
- `RAZORPAY_PAYMENTS_ENABLED` (`"false"` until migrations + partner credentials are active)
- `RAZORPAY_PARTNER_CLIENT_ID`
- `RAZORPAY_PARTNER_CLIENT_SECRET`
- `RAZORPAY_OAUTH_REDIRECT_URI`
- `RAZORPAY_OAUTH_STATE_SECRET` (>= 16 chars random secret for HMAC OAuth CSRF state)
- `RAZORPAY_WEBHOOK_SECRET`
- `RAZORPAY_TOKEN_ENCRYPTION_KEY` (32-byte hex or base64 key for AES-256-GCM token storage)
- `RAZORPAY_HOLD_MINUTES` (integer `5..30`, default `10`)

---

## 4. Remaining Pre-Launch Non-Payment Items
1. **Resend Verification & Password-Reset Email Testing:** Configure `RESEND_API_KEY` + verified sender domain (`RESEND_FROM_EMAIL`) on staging to run real signup verification and password reset flows.
2. **Isolated Staging Admin QA:** With explicit approval, provision one isolated staging `platform_role = 'admin'` test user to exercise `/admin` business approval, suspension, category CRUD, and payment governance tabs.
3. **Multi-Staff Invitations & Member Management APIs:** Implement owner-controlled `staff_invites` creation/acceptance routes (`business_members` direct inserts remain blocked at DB level per Migration 14A).
4. **Vercel Automation Bypass Decision:** Revoke or rotate the staging `automation-bypass` secret (`SPv0***`) once automated `vercel curl` / CI verification is complete.
5. **Leaked-Password Protection (`password_hibp_enabled`):** Currently `false` on Supabase Free plan; enabling HIBP leaked-password checks requires Supabase Pro+ plan at production launch.
