# Slotwise — Staging Release Checklist

## 1. Current Staging Infrastructure Status (Updated for Commit `f44715b`)
Historical baseline (Phase 1): originally drafted before staging provisioning (`01–16`). Current verified staging infrastructure:
1. **Dedicated Staging Supabase Project:** `osnbqmlbvivqtsnwtlla` (`https://osnbqmlbvivqtsnwtlla.supabase.co`), isolated from production `ebxsmlcukmywxjsvjuzi`, with **`31/31`** canonical migrations applied (`20261212100611` through `20270101201110`; `20270101201110` pending Git commit in `supabase/migrations/`).
2. **Dedicated Staging Vercel Project:** `slotwise-staging` (`prj_mGanuxUq4I43mZ1mt8gzi6XSucCT`), deployed cleanly on `staging` @ `f44715bcd12b1c5b26b843a374ede75517e01709` (`dpl_FU73kFGBcJR3kaE3DCYEtsgdp33x` `Ready` / `Latest` at `https://slotwise-staging.vercel.app/`).
3. **Branch Isolation & Completed vs. Pending Checks:** `vercel.json` pins automatic deployments to `staging` (`"main": false, "staging": true`). Completed checks include Platform Admin live acceptance (`338f126`), Owner Pass 1–2 tenant/admin/cache isolation (`f2ef55c`), email suppress short-circuiting (`f947637`), Team hydration fix (`85351eb`), and live `f44715b` smoke QA. **Remaining pending/blocked items:** live Resend email routing (`EMAIL_ISOLATION_MODE` remains `suppress` while domain/routing QA is pending) and Razorpay Partner Sandbox QA (`RAZORPAY_PAYMENTS_ENABLED=false`, `SUBSCRIPTION_BILLING_ENABLED=false`).

## 2. Staging Database Preparation
1. Verify the staging Supabase project reference is **not** `ebxsmlcukmywxjsvjuzi`.
2. Replay/apply all canonical migrations in `supabase/migrations/` chronologically (`20261212100611` through `20270101201110`, `31/31`), excluding `supabase/drafts/`.
3. Verify `private.platform_config.storage_origin` in staging points to the staging Supabase API origin (`https://<staging-ref>.supabase.co`) so business media URL validation matches staging Storage.
4. Verify ACLs:
   - `public.rls_auto_enable()` has no `EXECUTE` for `public`, `anon`, or `authenticated`.
   - `private.handle_new_user()`, `private.on_business_created()`, `private.prevent_sole_owner_removal()`, and `private.set_updated_at()` allow `EXECUTE` only for `postgres`.
   - `ensure_rls`, `on_auth_user_created`, and all table triggers remain enabled (`O`).
5. Run Supabase Security Advisor on staging and verify `0028` and `0029` do not appear.

## 3. Staging Environment Variables (Names Only)
Verify these variables in Vercel Staging/Preview configuration without exposing values:
- `NEXT_PUBLIC_APP_URL` — exact staging origin (`https://<staging-domain>`).
- `NEXT_PUBLIC_SUPABASE_URL` — staging Supabase URL (`https://<staging-ref>.supabase.co`).
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — staging publishable key (anon key fallback supported).
- `SUPABASE_SECRET_KEY` — staging secret/service-role key (server-only).
- `RESEND_API_KEY` — sandbox/test Resend key if email testing is enabled.
- `RESEND_FROM_EMAIL` — verified sender address (note: Slotwise `src/schemas/env.ts` and `src/lib/email/resend.ts` read `RESEND_FROM_EMAIL`, not `NOTIFICATION_FROM_EMAIL`).
- `CRON_SECRET` — dedicated random bearer secret for `/api/cron/outbox` and `/api/cron/reminders`.
- `VERCEL=1` — automatically provided by Vercel so `extractTrustedClientIp()` trusts `x-vercel-forwarded-for`.

## 4. Supabase Auth Redirect URLs
In the staging Supabase project's **Authentication -> URL Configuration**:
- Set **Site URL** to `https://<staging-domain>`.
- Add `https://<staging-domain>/auth/callback` to **Redirect URLs**.

## 5. Staging E2E & Smoke Verification Checklist
Use disposable test accounts only; clean up created test records after completion.
- [ ] Public routes (`/`, directory category filters & search, `/b/<slug>`, published vs unpublished visibility).
- [ ] Auth flows (signup creates profile via `handle_new_user()`, login, logout, password reset request/update, `/auth/callback` redirect sanitization, unauthenticated `/dashboard` & `/admin` redirect).
- [ ] Booking flow (availability slots, free booking, `409` duplicate/overlap rejection, status transitions, booking confirmation).
- [ ] Booking-pass SSR & API (`/bookings/<token>` returns `200` + `Cache-Control: no-store`, malformed token returns `404`, `/bookings` returns `404`, >30 req/min returns `429` + `Retry-After` + `Cache-Control: no-store`, untrusted forwarded IP / RPC errors fail closed `503` without leaking tokens or DB errors).
- [ ] HTTP security headers on HTML and API responses (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy`, `Content-Security-Policy`, HTTPS `Strict-Transport-Security`).
- [ ] Authorization boundaries (unauthenticated `401`, cross-business UUID `403`, non-admin `403` on `/api/v1/admin/*`, missing/wrong `CRON_SECRET` `401` on `/api/cron/*`, invalid UUID `400`).
- [ ] Health & cron check (`GET /api/health` returns `200`; `GET /api/cron/outbox` with valid Bearer returns `200`).

## 6. Email Testing Precautions
- Use only disposable staging test email addresses (for example `@example.com` or dedicated QA mailboxes) or Resend sandbox mode.
- Never target real customer email addresses during staging verification.

## 7. Staging Rollback Strategy
1. **Application rollback:** Re-promote the previous verified Vercel staging deployment artifact or revert the staging branch commit and redeploy.
2. **Database rollback:** Prefer forward corrective migrations rather than resetting shared staging data unless disposable staging is intentionally wiped and replayed from canonical `supabase/migrations/`. Never restore `PUBLIC` execution privileges on functions locked down by Migrations 15–16 or legacy table/sequence grants.

## 8. Staging Sign-Off Criteria
Staging sign-off is complete ONLY when all of the following pass on the isolated staging deployment:
1. Dedicated staging Supabase project (`osnbqmlbvivqtsnwtlla`, distinct from `ebxsmlcukmywxjsvjuzi`) has all **`31/31`** canonical migrations (`20261212100611`–`20270101201110`) applied cleanly and zero `0028`/`0029` advisor warnings.
2. Staging Vercel build (`slotwise-staging`) deploys from the verified `staging` commit (`f44715bcd12b1c5b26b843a374ede75517e01709` / subsequent reconciled commit) without errors and uses staging-only environment variables (`Ready` at `https://slotwise-staging.vercel.app/`).
3. Public health, security headers, fail-closed `503`/`401` guards, Owner billing/reload persistence & `/admin` `403` isolation, Team hydration safety, Platform Admin `/admin` (`SaaS & Plans`) acceptance (all verified), **plus remaining blockers** — Resend live QA routing acceptance and Razorpay Partner Sandbox E2E QA — pass using staging test data with zero `5xx` responses or token/DB leaks.
