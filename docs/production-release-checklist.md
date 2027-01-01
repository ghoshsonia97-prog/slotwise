# Slotwise — Production Release Checklist

**Audit Date (UTC):** 2027-01-02 (Updated for `staging` @ `f44715b`)  
**Current Production Status:** **NOT READY FOR PRODUCTION**  
**Audited Baseline Branch:** `staging` @ `f44715bcd12b1c5b26b843a374ede75517e01709` (`slotwise-staging` `dpl_FU73kFGBcJR3kaE3DCYEtsgdp33x` `Ready`, `31/31` staging migrations applied including `20270101201110`)  
**Production Targets (Untouched During Audit):**
- **Production Branch:** `main` (`5b90059a08e5aaadaa71f70a6111ca12c3cfc023`, `origin/main` `d8870507a7769fe98f19b68af771039a43c68138`)
- **Production Vercel Project:** `slotwise` (`prj_J8RhQAZPrCOBCV2CWIPUxcZ85fPC`, team `team_qnA3NVCxDkYtcMYbLiTTpEmJ`, `live: false`, default domain `slotwise-blond.vercel.app`)
- **Production Supabase Project:** `ebxsmlcukmywxjsvjuzi` (`ACTIVE_HEALTHY`, PostgreSQL `17.12.0.002`, `ap-south-1`, currently at `15/31` migrations ending at `20261219220657_queue_session_and_ticket_security`; `16` migrations pending)

---

## Release Gate Summary

Do **NOT** merge to `main`, push production deployments, or enable live traffic until **every** blocker below is cleared in staging and signed off:

1. **Git Synchronization & Deployment Gate**
   - Review, test, and commit all audited staging fixes on `staging`, verify CI/staging sign-off, and merge `staging` into `main` via controlled PR.
   - Update [`vercel.json`](file:///Users/soniaghosh/slotwise/vercel.json) only during the authorized production-release prep so `git.deploymentEnabled` permits `main` when ready (currently `"main": false, "staging": true`).

2. **Staging End-to-End Sign-Off Still Missing**
   - **Completed on staging:** Platform Admin live acceptance (`338f126`), Owner Pass 1–2 live acceptance (`f2ef55c`), `EMAIL_ISOLATION_MODE=suppress` auth short-circuiting (`f947637`), Team hydration `#418` fix (`85351eb`), auth/billing isolation unit tests (`f44715b`), live smoke QA (`dpl_FU73kFGBcJR3kaE3DCYEtsgdp33x`), and FK/plan-RLS migration `20270101201110` applied cleanly (`31/31` on `osnbqmlbvivqtsnwtlla`, pending Git sync).
   - **Pending / Blocked on staging:**
     - **Resend live staging email routing QA** (`redirect` / `allowlist` verification against `slotwise-staging` with verified sender domain & `QR_HMAC_SECRET`; `EMAIL_ISOLATION_MODE` currently remains `suppress`).
     - **Razorpay Technology Partner Sandbox QA** (OAuth connect/disconnect, checkout order + HMAC verify, all 6 webhook event types with replay deduplication, full & partial refunds, hold expiry, and subscription billing flow against `slotwise-staging`; flags remain `false`).
     - Live plan-switch mutation acceptance with disposable fixture when separately authorized.

3. **Production Environment Variables (`slotwise` — Currently 0 Production-Scoped Vars)**
   All values below must be configured in **Production** scope on Vercel project `slotwise` (`prj_J8RhQAZPrCOBCV2CWIPUxcZ85fPC`) and **never** point to staging `osnbqmlbvivqtsnwtlla`:
   - `NEXT_PUBLIC_APP_URL` = verified production origin (`https://...`)
   - `NEXT_PUBLIC_SUPABASE_URL` = `https://ebxsmlcukmywxjsvjuzi.supabase.co`
   - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` = production `ebxsmlcukmywxjsvjuzi` publishable key
   - `SUPABASE_SECRET_KEY` = production `ebxsmlcukmywxjsvjuzi` secret key
   - `EMAIL_ISOLATION_MODE` = `off` (only after Resend production domain & sender verification pass)
   - `EMAIL_PRODUCTION_SENDER` = verified production sender domain / address matching `RESEND_FROM_EMAIL`
   - `RESEND_API_KEY` = production Resend API key
   - `RESEND_FROM_EMAIL` = verified production sender (e.g., `Slotwise <noreply@...>`)
   - `CRON_SECRET` = unique high-entropy production cron secret (used by `vercel.json` `*/15 * * * *` -> `/api/cron/reminders` and `/api/cron/outbox`)
   - `QR_HMAC_SECRET` = dedicated production 32+ byte random secret for check-in token/pass signing
   - `RAZORPAY_PAYMENTS_ENABLED` = `false` initially until production Partner OAuth & webhooks are verified (flip to `true` only with explicit authorization)
   - `SUBSCRIPTION_BILLING_ENABLED` = `false` initially (flip to `true` only when subscription billing launch is authorized)
   - **When enabling Razorpay payments/billing in production:**
     - `RAZORPAY_PARTNER_CLIENT_ID` (live Partner app)
     - `RAZORPAY_PARTNER_CLIENT_SECRET` (live Partner app)
     - `RAZORPAY_OAUTH_REDIRECT_URI` = `https://<prod-domain>/api/v1/payments/oauth/callback`
     - `RAZORPAY_OAUTH_STATE_SECRET` (unique production secret)
     - `RAZORPAY_WEBHOOK_SECRET` (live Razorpay webhook secret)
     - `RAZORPAY_TOKEN_ENCRYPTION_KEY` (unique production 32-byte key)
     - `RAZORPAY_HOLD_MINUTES` (e.g. `15`)
   - Public support links (if customized for production): `NEXT_PUBLIC_SUPPORT_EMAIL`, `NEXT_PUBLIC_BILLING_SUPPORT_URL`
   - Remove or isolate any stale `Preview`-scoped variables on `slotwise` (`prj_J8RhQAZPrCOBCV2CWIPUxcZ85fPC`) currently pointing to staging `osnbqmlbvivqtsnwtlla` if Preview builds on `slotwise` should not touch staging.

4. **Production Supabase Pre-Migration & Database Checklist (`ebxsmlcukmywxjsvjuzi`)**
   - **Mandatory Pre-Migration Backup:** Confirm physical/logical backup & PITR status on `ebxsmlcukmywxjsvjuzi` before applying any DDL.
   - **Verify `private.platform_config.storage_origin`:** Ensure row `key = 'storage_origin'` equals `https://ebxsmlcukmywxjsvjuzi.supabase.co`.
   - **Apply Pending Migrations in Strict Order (16 migrations):**
     1. `20261220192550_restrict_rls_auto_enable_execution.sql` (resolves production Supabase security advisor `0028` & `0029` `WARN` on `public.rls_auto_enable()`)
     2. `20261220193804_restrict_private_trigger_function_execution.sql`
     3. `20261223212849_payment_enums.sql`
     4. `20261223213215_razorpay_payments.sql`
     5. `20261224190646_saas_subscriptions_and_referrals.sql`
     6. `20261224190752_saas_security_and_lifecycle_hardening.sql`
     7. `20261225192758_atomic_invoice_cancellation_rpc.sql`
     8. `20261225222347_align_reschedule_appointment_rules.sql`
     9. `20261227190145_harden_payment_and_referral_rls.sql`
     10. `20261227215707_guest_checkout_cancel_capability.sql`
     11. `20261227215730_harden_legacy_table_grants.sql`
     12. `20261227221114_harden_legacy_sequence_grants.sql`
     13. `20261231093117_harden_pending_billing_interval.sql`
     14. `20261231111915_harden_publishing_entitlements_and_expiry.sql`
     15. `20261231184943_fix_request_subscription_plan_change_void_metadata.sql`
     16. `20270101201110_add_fk_indexes_and_consolidate_plan_rls.sql` *(applied on staging `osnbqmlbvivqtsnwtlla`; NOT applied on production `ebxsmlcukmywxjsvjuzi`)*
   - **Post-Migration Database Verification on `ebxsmlcukmywxjsvjuzi`:**
     - Confirm `supabase_migrations.schema_migrations` count = 31.
     - Re-run `get_advisors` (`security` & `performance`) on `ebxsmlcukmywxjsvjuzi`: verify `0028` and `0029` `rls_auto_enable()` warnings are cleared; confirm `auth_leaked_password_protection` (Supabase Pro+ Auth setting) is enabled before launch.
     - Confirm seeded `public.subscription_plans` (`starter`, `professional`, `business_plus`, `custom`) and `public.platform_billing_settings`.
     - Confirm RLS & service-role-only execution grants on financial/admin RPCs (`request_subscription_plan_change`, `cancel_open_subscription_invoice`, `accept_staff_invite_with_quota`, `expire_business_trials_and_subscriptions`, payment/webhook tables).

5. **Supabase Auth, Custom SMTP & DNS / Domain Configuration**
   - Configure production Site URL and Redirect URLs in Supabase Auth for `ebxsmlcukmywxjsvjuzi` (`/auth/callback`, `/auth/reset`, custom production domain).
   - Enable Leaked Password Protection (HIBP) in production Supabase Auth (requires Supabase Pro plan or higher).
   - Configure Custom SMTP / Resend SPF, DKIM, and DMARC DNS records on the production domain; update auth email rate limits for production volume.
   - Attach verified custom production domain in Vercel (`slotwise`) and verify TLS/SSL certificate issuance.
   - Review Vercel `ssoProtection` setting on `slotwise` (`currently enabled: all_except_custom_domains` — ensure public production URL/custom domain serves unauthenticated visitors cleanly without Vercel login walls).

6. **Public Legal, Trust & Razorpay Partner Compliance Content**
   Replace all `(Draft)` / `[TO BE CONFIRMED]` / placeholder legal entity, registered address, grievance officer, jurisdiction, GST/tax, and commercial terms before public launch or Razorpay live KYC review:
   - [`src/app/about/page.tsx`](file:///Users/soniaghosh/slotwise/src/app/about/page.tsx)
   - [`src/app/contact/page.tsx`](file:///Users/soniaghosh/slotwise/src/app/contact/page.tsx)
   - [`src/app/privacy/page.tsx`](file:///Users/soniaghosh/slotwise/src/app/privacy/page.tsx)
   - [`src/app/terms/page.tsx`](file:///Users/soniaghosh/slotwise/src/app/terms/page.tsx)
   - [`src/app/refund-policy/page.tsx`](file:///Users/soniaghosh/slotwise/src/app/refund-policy/page.tsx)
   - [`src/app/cancellation-policy/page.tsx`](file:///Users/soniaghosh/slotwise/src/app/cancellation-policy/page.tsx)
   - [`src/components/layout/policy-page-shell.tsx`](file:///Users/soniaghosh/slotwise/src/components/layout/policy-page-shell.tsx) & [`src/components/layout/site-footer.tsx`](file:///Users/soniaghosh/slotwise/src/components/layout/site-footer.tsx)
   - [`src/components/pricing/pricing-experience.tsx`](file:///Users/soniaghosh/slotwise/src/components/pricing/pricing-experience.tsx) & [`docs/razorpay-technology-partner-onboarding.md`](file:///Users/soniaghosh/slotwise/docs/razorpay-technology-partner-onboarding.md)

7. **Observability, Security & Go-Live Smoke Verification**
   - Confirm `src/lib/security/headers.ts` CSP policy readiness (`Report-Only` verified -> evaluate enforcing CSP + `upgrade-insecure-requests` on HTTPS custom domain if desired).
   - Confirm Vercel Cron schedule (`*/15 * * * *` -> `/api/cron/reminders`) invokes cleanly in Production with `200 OK` and purges expired rate-limit buckets, holds, trials, and outbox rows.
   - Configure Vercel log drains / runtime error alerting and backup monitoring.
   - Run read-only production health & security smoke checks (`/api/health`, `/`, `/pricing`, `/b/...`, security headers, fail-closed checks) immediately after promotion.
