import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiPlatformAdmin } from "@/lib/auth/guards";
import { loadAdminSaasOverview } from "@/lib/subscriptions/analytics";
import {
  isSubscriptionSchemaMissingError,
  mapPlanRow,
} from "@/lib/subscriptions/entitlements";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  adminUpdateBillingSettingsSchema,
  adminUpdatePlanSchema,
} from "@/schemas/subscription";

export async function GET() {
  const { user, errorResponse } = await requireApiPlatformAdmin();
  if (errorResponse || !user) {
    return errorResponse!;
  }

  try {
    const admin = createSupabaseAdminClient();
    const overview = await loadAdminSaasOverview(admin);

    if (!overview.schemaReady) {
      return apiPrivateSuccess({
        ...overview,
        plans: [],
        subscriptions: [],
        referrals: [],
      });
    }

    const [plansRes, subsRes, openInvoicesRes, businessesRes, profilesRes, convRes] =
      await Promise.all([
        admin
          .from("subscription_plans")
          .select("*")
          .order("sort_order", { ascending: true }),
        admin
          .from("business_subscriptions")
          .select("*")
          .order("updated_at", { ascending: false })
          .limit(100),
        admin
          .from("subscription_invoices")
          .select(
            "id, business_id, plan_id, invoice_number, billing_interval, status, created_at",
          )
          .eq("status", "open")
          .order("created_at", { ascending: false })
          .limit(200),
        admin
          .from("businesses")
          .select("id, name, slug, status, owner_id")
          .limit(500),
        admin.from("profiles").select("id, full_name, email").limit(500),
        admin
          .from("referral_conversions")
          .select(
            "id, referrer_business_id, referred_business_id, referral_code, status, activated_at, converted_at, created_at",
          )
          .order("created_at", { ascending: false })
          .limit(50),
      ]);

    const plans = (plansRes.data ?? []).map(mapPlanRow);
    const planById = new Map(plans.map((p) => [p.id, p]));
    const bizById = new Map((businessesRes.data ?? []).map((b) => [b.id, b]));
    const profById = new Map((profilesRes.data ?? []).map((p) => [p.id, p]));
    const openInvoiceByBusinessId = new Map<
      string,
      {
        plan_id: string | null;
        invoice_number: string;
        billing_interval: string | null;
      }
    >();
    for (const inv of openInvoicesRes.data ?? []) {
      if (inv.business_id && !openInvoiceByBusinessId.has(inv.business_id)) {
        openInvoiceByBusinessId.set(inv.business_id, inv);
      }
    }

    const subscriptions = (subsRes.data ?? []).map((s) => {
      const biz = bizById.get(s.business_id);
      const owner = profById.get(s.owner_id);
      const plan = planById.get(s.plan_id);
      const openInvoice = openInvoiceByBusinessId.get(s.business_id);
      const pendingPlan = s.pending_plan_id
        ? planById.get(s.pending_plan_id)
        : undefined;
      const matchingOpenInvoice =
        pendingPlan && openInvoice?.plan_id === s.pending_plan_id
          ? openInvoice
          : undefined;
      return {
        ...s,
        businessName: biz?.name ?? "Unknown business",
        businessSlug: biz?.slug ?? "",
        businessStatus: biz?.status ?? "pending_verification",
        ownerEmail: owner?.email ?? "",
        ownerName: owner?.full_name ?? "",
        planName: plan?.name ?? "Starter",
        planSlug: plan?.slug ?? "starter",
        pendingPlanName: pendingPlan?.name ?? null,
        pendingPlanSlug: pendingPlan?.slug ?? null,
        pendingBillingInterval:
          (matchingOpenInvoice?.billing_interval as
            | "monthly"
            | "annual"
            | null) ?? null,
        pendingInvoiceNumber: matchingOpenInvoice?.invoice_number ?? null,
      };
    });

    const referrals = (convRes.data ?? []).map((r) => ({
      ...r,
      referrerBusinessName:
        bizById.get(r.referrer_business_id)?.name ?? "Unknown referrer",
      referredBusinessName:
        bizById.get(r.referred_business_id)?.name ?? "Unknown business",
    }));

    return apiPrivateSuccess({
      ...overview,
      plans,
      subscriptions,
      referrals,
    });
  } catch (err) {
    console.error("[admin/saas/get] Failed:", err);
    return apiPrivateError("INTERNAL_ERROR", "Unable to load SaaS analytics.", 500);
  }
}

export async function PATCH(request: NextRequest) {
  const { user, errorResponse } = await requireApiPlatformAdmin();
  if (errorResponse || !user) {
    return errorResponse!;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiPrivateError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const admin = createSupabaseAdminClient();
  const payload = body as { kind?: string; [k: string]: unknown };

  if (payload?.kind === "settings") {
    const parsed = adminUpdateBillingSettingsSchema.safeParse(payload);
    if (!parsed.success) {
      return apiPrivateError(
        "BAD_REQUEST",
        parsed.error.issues[0]?.message ?? "Invalid billing settings.",
        400,
      );
    }

    const { data: prev } = await admin
      .from("platform_billing_settings")
      .select("default_trial_days, grace_period_days, enforce_plan_limits")
      .eq("id", true)
      .maybeSingle();

    const { error: updErr } = await admin
      .from("platform_billing_settings")
      .update({
        default_trial_days: parsed.data.defaultTrialDays,
        grace_period_days: parsed.data.gracePeriodDays,
        enforce_plan_limits: parsed.data.enforcePlanLimits,
        updated_by: user.id,
      })
      .eq("id", true);

    if (updErr) {
      if (isSubscriptionSchemaMissingError(updErr)) {
        return apiPrivateError(
          "INTERNAL_ERROR",
          "Subscription schema is not yet applied.",
          503,
        );
      }
      return apiPrivateError("INTERNAL_ERROR", "Unable to save billing settings.", 500);
    }

    await admin.from("audit_logs").insert({
      actor_id: user.id,
      action: "admin.billing_settings_updated",
      target_type: "platform_billing_settings",
      target_id: "default",
      metadata: {
        previous: prev ?? null,
        updated: parsed.data,
      },
    });

    return apiPrivateSuccess({ settings: parsed.data });
  }

  if (payload?.kind === "plan") {
    const parsed = adminUpdatePlanSchema.safeParse(payload);
    if (!parsed.success) {
      return apiPrivateError(
        "BAD_REQUEST",
        parsed.error.issues[0]?.message ?? "Invalid plan configuration.",
        400,
      );
    }

    const { data: prevPlan } = await admin
      .from("subscription_plans")
      .select("*")
      .eq("id", parsed.data.planId)
      .maybeSingle();

    if (!prevPlan) {
      return apiPrivateError("NOT_FOUND", "Subscription plan not found.", 404);
    }

    const { data: updatedPlan, error: updErr } = await admin
      .from("subscription_plans")
      .update({
        name: parsed.data.name,
        description: parsed.data.description,
        monthly_price_subunits: parsed.data.monthlyPriceSubunits,
        annual_price_subunits: parsed.data.annualPriceSubunits,
        is_public: parsed.data.isPublic,
        is_active: parsed.data.isActive,
        is_custom_starting_at: parsed.data.isCustomStartingAt,
        features: parsed.data.features,
        entitlements: parsed.data.entitlements,
      })
      .eq("id", parsed.data.planId)
      .select("*")
      .single();

    if (updErr || !updatedPlan) {
      return apiPrivateError("INTERNAL_ERROR", "Unable to update subscription plan.", 500);
    }

    await admin.from("audit_logs").insert({
      actor_id: user.id,
      action: "admin.subscription_plan_updated",
      target_type: "subscription_plan",
      target_id: updatedPlan.id,
      metadata: {
        slug: updatedPlan.slug,
        previousMonthlySubunits: prevPlan.monthly_price_subunits,
        newMonthlySubunits: updatedPlan.monthly_price_subunits,
        previousAnnualSubunits: prevPlan.annual_price_subunits,
        newAnnualSubunits: updatedPlan.annual_price_subunits,
      },
    });

    return apiPrivateSuccess({ plan: mapPlanRow(updatedPlan) });
  }

  return apiPrivateError("BAD_REQUEST", "Unsupported update kind.", 400);
}
