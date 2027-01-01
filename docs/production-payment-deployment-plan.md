# Slotwise — Production Payment & Security Migration Deployment Plan

> **Strict Guardrail:** Staging (`osnbqmlbvivqtsnwtlla`) has all `31` canonical migrations applied cleanly (`20261212100611` through `20270101201110` at verified staging baseline `f44715bcd12b1c5b26b843a374ede75517e01709`, with `20270101201110` pending Git commit in `supabase/migrations/`). Production (`ebxsmlcukmywxjsvjuzi`) remains untouched at `15` migrations (`20261212100611` through `20261219220657`), leaving `16` pending migrations for authorized production rollout. **Do NOT apply any migrations to production without explicit authorization.**

---

## 1. Current Verified Migration Parity

| Logical Step | Local Filename | SHA-256 | Staging (`osnbqmlbvivqtsnwtlla`) | Production (`ebxsmlcukmywxjsvjuzi`) |
|---|---|---|---|---|
| 01–14B (15 migrations) | `20261212100611`..`20261219220657` | Matched | Applied (`15`) | Applied (`15`) |
| Migration 15 (`rls_auto_enable` ACL) | `20261220192550_restrict_rls_auto_enable_execution.sql` | Verified in unit suite | Applied (`20261220220122`) | Pending |
| Migration 16 (`private.*` trigger ACL) | `20261220193804_restrict_private_trigger_function_execution.sql` | Verified in unit suite | Applied (`20261220220132`) | Pending |
| Payment 12A v6 (enums + `refund_partially_processed`) | `20261223212849_payment_enums.sql` | `be18187e3bdcdf6abc1897b669fc49ba94df41f565f6953574340e1fea6b1fa0` | Applied (`20261223212849`) | Pending |
| Payment 12B v5 (tables, triggers, RPCs) | `20261223213215_razorpay_payments.sql` | `34aa31256d9d4e64a4914fb07fef9f39baa192d4bf735ad8d918b8ef1b54a622` | Applied (`20261223213215`) | Pending |
| SaaS Subscriptions & Referrals | `20261224190646_saas_subscriptions_and_referrals.sql` | Verified in unit suite | Applied (`20261224190646`) | Pending |
| SaaS Security & Lifecycle Hardening | `20261224190752_saas_security_and_lifecycle_hardening.sql` | Verified in unit suite | Applied (`20261224190752`) | Pending |
| Atomic Invoice Cancellation RPC | `20261225192758_atomic_invoice_cancellation_rpc.sql` | `e7a3166eb01a905de8747cffb315b4dd54b8401323d87696297dda34c898025a` | Applied (`20261225192758`) | Pending |
| Reschedule Exclusion Rules | `20261225222347_align_reschedule_appointment_rules.sql` | Committed | Applied (`20261225222347`) | Pending |
| Payment & Referral RLS Hardening | `20261227190145_harden_payment_and_referral_rls.sql` | Committed | Applied (`20261227190145`) | Pending |
| Guest Checkout Cancel Capability | `20261227215707_guest_checkout_cancel_capability.sql` | Committed | Applied (`20261227215707`) | Pending |
| Legacy Table Grant Hardening | `20261227215730_harden_legacy_table_grants.sql` | Committed | Applied (`20261227215730`) | Pending |
| Legacy Sequence Grant Hardening | `20261227221114_harden_legacy_sequence_grants.sql` | Committed | Applied (`20261227221114`) | Pending |
| Pending Billing Interval Preservation | `20261231093117_harden_pending_billing_interval.sql` | Committed | Applied (`20261231093117`) | Pending |
| Publishing Sync & Expiry Hardening | `20261231111915_harden_publishing_entitlements_and_expiry.sql` | Committed | Applied (`20261231111915`) | Pending |
| Plan-Change Void Metadata Fix | `20261231184943_fix_request_subscription_plan_change_void_metadata.sql` | `ab6b7b449788a47ea0c88f38754aa4573eca809c8634be05f2a9031131a6a899` | Applied (`20261231184943`) | Pending |
| FK Indexes & Plan RLS Consolidation | `20270101201110_add_fk_indexes_and_consolidate_plan_rls.sql` | `d720854dd4041d402f192a992e06a1e0f6ec133e816e0cebd1452c8db80a3e88` | Applied (`20270101201110`; pending Git commit) | Pending |

Historical drafts in `supabase/drafts/` (`v1..v5` for 12A, `v1..v4` for 12B, `migration-14_pending_business_limit.sql`, guest cancel & legacy grant drafts, and `add_fk_indexes_and_consolidate_plan_rls.sql`) are **excluded** from `supabase/migrations/` and must remain archived locally only.

---

## 2. Payment Schema & Security Verification Summary
1. **Partial & Multi-Attempt Refunds:** `20261223212849` adds `refund_partially_processed`; `claim_payment_refund` computes remaining refundable balance (`captured_amount_subunits - sum(processed)`) under `appointments -> payment_orders -> payment_refund_attempts` `FOR UPDATE` locking and enforces single in-flight refund per order via `payment_refund_attempts_one_active_idx`. `record_payment_refund_outcome` checks exact amount/currency match and monotonic timestamps.
2. **Expired Hold Cleanup:** Reaped inside `book_appointment()`, `reserve_appointment_for_payment()`, `reschedule_appointment()`, AND `expire_unpaid_appointments()` (invoked by `/api/cron/reminders` every 15 minutes).
3. **RPC & Trigger Privileges:**
   - All `public.*` payment/booking/refund/webhook RPCs have `SECURITY INVOKER`, `SET search_path = ''`, and `EXECUTE` granted strictly to `service_role` (`public`, `anon`, `authenticated` revoked), except `analytics_business_summary` which checks `private.is_business_member` / `is_platform_admin` and stays `authenticated`-executable.
   - All `private.*` trigger functions (`protect_appointment_payment_fields`, `sync_cancelled_paid_appointment_refund`) have `EXECUTE` revoked from `public`, `anon`, `authenticated`, and `service_role`.
   - Sensitive columns on `business_payment_accounts` (`public_token`, `access_token_encrypted`, `refresh_token_encrypted`) are excluded from `authenticated` `SELECT` column grants.

---

## 3. Authorized Production Deployment Sequence (When Approved)
1. **Pre-Deployment Backup:** Create a full logical `pg_dump -Fc` backup of production `ebxsmlcukmywxjsvjuzi` outside the repo and verify `pg_restore --list`. Keep `RAZORPAY_PAYMENTS_ENABLED=false` and `SUBSCRIPTION_BILLING_ENABLED=false`.
2. **Apply All 16 Pending Migrations Sequentially (Order `20261220192550` through `20270101201110`):**
   1. `20261220192550_restrict_rls_auto_enable_execution.sql`
   2. `20261220193804_restrict_private_trigger_function_execution.sql`
   3. `20261223212849_payment_enums.sql` *(MUST commit in its own transaction BEFORE referencing new enum values in 12B DDL — avoids PostgreSQL `55P04`)*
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
   16. `20270101201110_add_fk_indexes_and_consolidate_plan_rls.sql`
3. **Post-Apply Verification:** Verify `supabase_migrations.schema_migrations`, `get_advisors` (`0` errors), ACLs on all RPCs/triggers, and `payments` API routes returning `503`/`403` disabled state until authorized.
4. **Rollback / Forward Recovery Strategy:**
   - **Application kill-switch:** Set `RAZORPAY_PAYMENTS_ENABLED=false` / `SUBSCRIPTION_BILLING_ENABLED=false` to immediately block all checkout/OAuth/webhook/billing endpoints without DDL rollback.
   - **Database rollback:** Restore pre-deployment `pg_dump -Fc` snapshot (PostgreSQL enum values cannot be dropped via `ALTER TYPE ... DROP VALUE`). Any subsequent fix uses forward-only migrations.
