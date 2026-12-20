# Slotwise — Remaining Security & Hardening Findings

This report summarizes read-only production Security & Performance Advisor inspections of Supabase project `ebxsmlcukmywxjsvjuzi` alongside application-level security follow-up items.

## Finding Matrix

| Identifier | Severity | Affected Object(s) | Current Status | Intentional? | Paid Plan Required? | Recommended Fix & Closure Evidence |
|---|---|---|---|---|---|---|
| `0028_anon_security_definer_function_executable` | Medium (`WARN`) | `public.rls_auto_enable()` | Open in production; fixed locally in Migration 15 | No | No | Apply Migration 15 (`20261220192550_restrict_rls_auto_enable_execution.sql`). Close when `has_function_privilege('anon', ...)` = `false` and Advisor clears `0028`. |
| `0029_authenticated_security_definer_function_executable` | Medium (`WARN`) | `public.rls_auto_enable()` | Open in production; fixed locally in Migration 15 | No | No | Apply Migration 15 (`20261220192550_restrict_rls_auto_enable_execution.sql`). Close when `has_function_privilege('authenticated', ...)` = `false` and Advisor clears `0029`. |
| Internal `private.*` triggers (`proacl = NULL`) | Low (Defense-in-depth) | `private.handle_new_user()`, `private.on_business_created()`, `private.prevent_sole_owner_removal()`, `private.set_updated_at()` | Open in production; fixed locally in Migration 16 | No | No | Apply Migration 16 (`20261220193804_restrict_private_trigger_function_execution.sql`). Unreachable via PostgREST or SQL RPC. Close when `proacl = {postgres=X/postgres}` verified in prod. |
| `auth_leaked_password_protection` | Medium (`WARN`) | Supabase Auth (`Auth`) | Open in production | No | **Yes** (Pro+ plan) | Upgrade Supabase plan when authorized, enable **Prevent use of leaked passwords** in Dashboard -> Authentication -> Providers / Password Security, verify breached-password rejection and Advisor closure. |
| Strict `script-src` / `style-src` nonce CSP | Low–Medium (App Hardening) | `next.config.ts`, `src/proxy.ts`, `src/app/layout.tsx` | Deferred | N/A | No | Add per-request nonce generation in `proxy.ts`, dynamic rendering alignment for `cacheComponents: true`, nonce forwarding to `THEME_INIT_SCRIPT`, and staging E2E verification. Close when active without `'unsafe-inline'`. |
| `0008_rls_enabled_no_policy` (4 tables) | Informational (`INFO`) | `private.platform_config`, `private.rate_limit_buckets`, `public.notification_delivery_logs`, `public.notification_outbox` | Present in production | **Yes** | No | Intentionally deny-all to `anon` and `authenticated`; accessed strictly via `service_role` and `SECURITY DEFINER` RPCs. Keep unchanged. |
| `0001_unindexed_foreign_keys` (9 constraints) | Informational (`INFO`) | `appointments`, `queue_tickets`, `staff_schedules`, `staff_services`, `staff_time_off` | Present in production | Deferred | No | Composite `(business_id, ...)` tenant-consistency FKs; evaluate dedicated composite indexes only if production delete/update query plans warrant them. |
| `0005_unused_index` (9 indexes) | Informational (`INFO`) | `staff_invites`, `queue_tickets`, `notification_outbox`, `notification_delivery_logs`, `business_public_profiles`, `businesses`, `business_public_staff` | Present in production | **Yes** | No | Operational and public-directory indexes showing 0 scans only due to low pre-launch traffic. Retain intentionally to preserve runtime query performance. |

## Detailed Notes

### 1. Supabase Auth Leaked-Password Protection
- **Application password controls:** `src/schemas/auth.ts` enforces 8–72 character password validation consistently in `signupSchema` and `updatePasswordSchema`, with safe error handling in `signup-form.tsx` and `reset-password-form.tsx`.
- **UI honesty:** No form or documentation claims HaveIBeenPwned screening is active. No custom client-side password-list workaround has been added.

### 2. Deferred Strict Nonce CSP
- Baseline directives `frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'` are active without `'unsafe-inline'` or `'unsafe-eval'`.
- Full nonce enforcement requires aligning `RootLayout` (`THEME_INIT_SCRIPT`), Next.js streaming hydration scripts, Recharts inline styles, and `cacheComponents: true` per Next.js 16 dynamic-rendering nonce requirements, followed by full staging regression testing.

### 3. Staging Infrastructure & Postponed Payment Drafts
- **Staging:** No dedicated staging Supabase project or Vercel staging deployment exists yet; see `docs/releases/STAGING_RELEASE_CHECKLIST.md`.
- **Razorpay / Payments:** All 11 SQL draft files in `supabase/drafts/` remain experimental/postponed and excluded from commits and deployments.
