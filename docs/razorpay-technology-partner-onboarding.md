# Slotwise — Razorpay Technology Partner Onboarding & Verification Package

> **Status:** Prepared for internal review and submission ONLY after Merchant KYC, Website Verification, and all `[TO BE CONFIRMED]` operator details are finalized. Do not claim Partner approval or enable live payments prematurely.

---

## Part 1: Twelve-Point Architecture & Compliance Overview

### 1. Business & Platform Description
- **Platform Name:** Slotwise
- **Legal Operator:** `[TO BE CONFIRMED: Legal Entity Name & Registration Number]`
- **Production Website:** `[TO BE CONFIRMED: https://your-final-production-domain]` *(Do NOT submit `https://slotwise-staging.vercel.app` as production.)*
- **Product Summary:** Multi-tenant SaaS appointment booking, staff resource scheduling, and virtual check-in queue software serving independent local service businesses (clinics, salons, fitness studios, consultants).

### 2. Multi-Tenant Architecture
- Every service business has an isolated tenant workspace (`public.businesses`) governed by Supabase Row-Level Security (RLS) and atomic PostgreSQL RPCs.
- Customer appointments, service catalogs, staff rosters, and payment ledgers are keyed strictly by `business_id` with composite foreign keys `(business_id, id)` on `payment_orders` and `payment_refund_attempts`.

### 3. Customer-to-Business Payment Collection Flow
- Businesses publish priced services with a server-enforced minor-unit currency price (`expected_amount_subunits`).
- When online checkout is enabled for a service, `POST /api/v1/payments/checkout` calls `public.reserve_appointment_for_payment` to acquire a time-limited reservation hold (`pending_payment`, default 10 minutes), fetches the business's decrypted OAuth `access_token`, creates a Razorpay Order (`POST https://api.razorpay.com/v1/orders` with `payment_capture: 1`), and returns ONLY the merchant `public_token` + `order_id` to the customer's browser for Razorpay Standard Checkout.
- Supported payment methods enabled on the connected merchant account (Cards, UPI, Netbanking across AU Small Finance Bank, SBI, ICICI, HDFC, Federal, Yes Bank, Axis Bank, etc.) render natively inside Razorpay Standard Checkout without Slotwise intercepting or storing raw payment instrument credentials.

### 4. Technology Partner OAuth 2.0 Flow
- Authorization initiation (`GET /api/v1/payments/oauth/connect`, owner-only) redirects to `https://auth.razorpay.com/authorize?response_type=code&client_id=...&redirect_uri=...&scope=read_write&state=<HMAC>`.
- OAuth state is HMAC-SHA256 signed with server secret (`RAZORPAY_OAUTH_STATE_SECRET`), 10-minute TTL, cryptographic random nonce, authenticated `userId` binding, and open-redirect-guarded `returnTo`.
- Callback (`GET /api/v1/payments/oauth/callback`) validates authenticated user ownership (`business_members.role = 'owner'`), exchanges authorization `code` at `POST https://auth.razorpay.com/token`, encrypts tokens immediately, and audits `payment.merchant_connected`.
- Token refresh handles rotated `refresh_token` pairs atomically, detects concurrent worker refreshes, and marks `connection_status = 'error'` on HTTP `400`/`401`.
- Disconnect (`POST /api/v1/payments/oauth/disconnect`) revokes tokens via `POST https://auth.razorpay.com/revoke`, wipes ciphertexts, and audits `payment.merchant_disconnected`.

### 5. Merchant Account Mapping
- One active row per `business_id` in `public.business_payment_accounts`, recording `razorpay_account_id`, `public_token`, `scopes`, `supported_currencies`, `is_live_mode`, and encrypted tokens.
- Payment orders store the foreign key `(business_id, payment_account_id)` so historical orders remain bound to the merchant account record that created them.

### 6. Data Security & Credential Handling
- OAuth `access_token` and `refresh_token` are encrypted at rest with **AES-256-GCM** bound to `business_id` via Additional Authenticated Data (AAD), preventing cross-tenant ciphertext transplantation.
- PostgreSQL column-level privileges (`REVOKE ALL ... GRANT SELECT (...)`) exclude `public_token`, `access_token_encrypted`, and `refresh_token_encrypted` from `authenticated` / `anon` clients. All mutations execute strictly via `service_role`-only RPCs.

### 7. Customer Payment Experience
- Customer sees explicit pre-checkout summary (`Direct payment to <Business Name> via Razorpay`, amount, currency, no added Slotwise fee).
- Appointment holds (`pending_payment`) display live expiry countdowns, recover across browser refreshes within the hold window, verify payment server-side via Partner `client_secret` HMAC + Razorpay `GET /v1/payments/:id` & `GET /v1/orders/:id`, allow network-interrupted verification retry without re-charging, and never confirm bookings on client-only callbacks or failed/cancelled payments.

### 8. Refund & Cancellation Responsibilities
- Each participating business sets its storefront appointment cancellation cutoff window and is solely responsible for customer service refunds.
- Partial and full refunds are claimed atomically via `claim_payment_refund` (single in-flight attempt guard, cumulative cap `<= captured_amount_subunits`), submitted directly to `POST /v1/payments/:id/refund` with `X-Razorpay-Idempotency`, and reconciled via `record_payment_refund_outcome`.
- Overpayments, amount/currency mismatches, or late captures after hold expiry automatically cancel the unpaid appointment hold (`late_payment_refund_required` / `amount_mismatch`) and flag the order for refund.

### 9. Settlement Ownership
- All customer appointment payments settle directly from Razorpay into each business's own verified Razorpay merchant account. Slotwise acts strictly as a scheduling & software integration platform and never pools, holds, or custodially settles customer funds.

### 10. Webhook Architecture
- `POST /api/v1/webhooks/razorpay` reads exact raw request text, validates `X-Razorpay-Signature` with timing-safe HMAC-SHA256 (`RAZORPAY_WEBHOOK_SECRET`), requires `X-Razorpay-Event-Id`, hashes body SHA-256 into `begin_payment_webhook_event` for deduplication & payload-conflict rejection (`409`), and processes:
  - `payment.captured`, `order.paid`
  - `payment.failed`
  - `refund.processed`, `refund.failed`
  - `account.app.authorization_revoked` (wipes encrypted OAuth tokens immediately)

### 11. Platform Support & Contact Details
- Support Email: `[TO BE CONFIRMED]`
- Support Phone / Escalation Contact: `[TO BE CONFIRMED]`
- Registered Address: `[TO BE CONFIRMED]`
- Public policy draft pages staged at `/about`, `/contact`, `/pricing`, `/privacy`, `/terms`, `/cancellation-policy`, `/refund-policy`.

### 12. Required Documents & Eligibility Checklist (Manual User Verification)
- [ ] Business Entity KYC approved in Razorpay Dashboard (resolve `"Some products and API keys are restricted"` notice and confirm no pending clarifications).
- [ ] Final production domain live with completed legal entity/contact/policy disclosures (no `[TO BE CONFIRMED]` placeholders remaining) submitted under Razorpay **Account & Settings -> Website and app settings**.
- [ ] Live API keys unlocked (`Account & Settings -> API Keys`) after website approval.
- [ ] Razorpay Partner account confirmed as **Technology Partner** (request conversion from Service Partner if needed).
- [ ] OAuth Partner Application registered in **Partners -> Applications** for Test & Live modes with exact redirect URIs:
  - Staging: `https://slotwise-staging.vercel.app/api/v1/payments/oauth/callback`
  - Production: `https://[TO BE CONFIRMED: Production Domain]/api/v1/payments/oauth/callback`

---

## Part 2: Copy-Ready Technology Partner Onboarding Email

**To:** Razorpay Partner Onboarding / Solutions Support

**Subject:** Technology Partner Account & OAuth App Request — Slotwise Multi-Tenant Appointment Booking Platform

Hello Razorpay Partnerships Team,

We are building **Slotwise**, a multi-tenant Software-as-a-Service (SaaS) appointment scheduling and queue management platform for independent service businesses (`[TO BE CONFIRMED: Production Domain]`, operated by `[TO BE CONFIRMED: Legal Entity Name]`).

### Integration Model
We wish to operate under Razorpay's **Technology Partner (OAuth 2.0)** model so independent businesses using Slotwise can securely connect their own KYC-verified Razorpay merchant accounts and accept customer booking payments directly:

- **Direct Merchant Settlement:** Customer booking payments settle directly to each connected business's Razorpay merchant account. Slotwise does not pool or hold customer funds.
- **Authorization & Scopes:** Business owners authorize Slotwise via Razorpay OAuth 2.0 (`read_write` scope) to create orders (`POST /v1/orders`), verify payment captures (`GET /v1/payments/:id`, `GET /v1/orders/:id`), check/issue refunds (`POST /v1/payments/:id/refund`, `GET /v1/payments/:id/refunds`), and receive merchant webhooks (`payment.captured`, `order.paid`, `payment.failed`, `refund.processed`, `refund.failed`, `account.app.authorization_revoked`).
- **Checkout & Webhook Security:** Customer checkout loads `https://checkout.razorpay.com/v1/checkout.js` with the merchant `public_token` and server-created `order_id`. All payment signatures (`HMAC-SHA256` with Partner `client_secret`) and webhook signatures (`X-Razorpay-Signature`) are verified strictly server-side, and OAuth tokens are stored encrypted with AES-256-GCM.

### Account Details & Requests
- **Razorpay Merchant / Partner Email:** `[TO BE CONFIRMED]`
- **Razorpay Merchant ID:** `[TO BE CONFIRMED]`
- **Staging OAuth Redirect URI:** `https://slotwise-staging.vercel.app/api/v1/payments/oauth/callback`
- **Staging Webhook Endpoint:** `https://slotwise-staging.vercel.app/api/v1/webhooks/razorpay`
- **Production OAuth Redirect URI:** `https://[TO BE CONFIRMED]/api/v1/payments/oauth/callback`

Could you please:
1. Confirm our partner account type is enabled as **Technology Partner** (or guide any remaining KYC / website requirements on our account).
2. Enable Partner OAuth Application creation (`client_id` / `client_secret`) in Sandbox/Test Mode so we can validate connected-merchant OAuth, Standard Checkout (UPI, Cards, Netbanking), webhooks, and partial refunds prior to Production review.

Thank you,

`[TO BE CONFIRMED: Founder / Authorized Signatory Name]`

`[TO BE CONFIRMED: Support Email & Phone]`
