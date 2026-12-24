import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/lib/api-response";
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
      return NextResponse.json(
        {
          data: {
            ...overview,
            plans: [],
            subscriptions: [],
            referrals: [],
          },
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    const [plansRes, subsRes, businessesRes, profilesRes, convRes] =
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

    const subscriptions = (subsRes.data ?? []).map((s) => {
      const biz = bizById.get(s.business_id);
      const owner = profById.get(s.owner_id);
      const plan = planById.get(s.plan_id);
      return {
        ...s,
        businessName: biz?.name ?? "Unknown business",
        businessSlug: biz?.slug ?? "",
        businessStatus: biz?.status ?? "pending_verification",
        ownerEmail: owner?.email ?? "",
        ownerName: owner?.full_name ?? "",
        planName: plan?.name ?? "Starter",
        planSlug: plan?.slug ?? "starter",
      };
    });

    const referrals = (convRes.data ?? []).map((r) => ({
      ...r,
      referrerBusinessName:
        bizById.get(r.referrer_business_id)?.name ?? "Unknown referrer",
      referredBusinessName:
        bizById.get(r.referred_business_id)?.name ?? "Unknown business",
    }));

    return NextResponse.json(
      {
        data: {
          ...overview,
          plans,
          subscriptions,
          referrals,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error("[admin/saas/get] Failed:", err);
    return apiError("INTERNAL_ERROR", "Unable to load SaaS analytics.", 500);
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
    return apiError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const admin = createSupabaseAdminClient();
  const payload = body as { kind?: string; [k: string]: unknown };

  if (payload?.kind === "settings") {
    const parsed = adminUpdateBillingSettingsSchema.safeParse(payload);
    if (!parsed.success) {
      return apiError(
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
        return apiError(
          "INTERNAL_ERROR",
          "Subscription schema is not yet applied.",
          503,
        );
      }
      return apiError("INTERNAL_ERROR", "Unable to save billing settings.", 500);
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

    return NextResponse.json(
      { data: { settings: parsed.data } },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (payload?.kind === "plan") {
    const parsed = adminUpdatePlanSchema.safeParse(payload);
    if (!parsed.success) {
      return apiError(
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
      return apiError("NOT_FOUND", "Subscription plan not found.", 404);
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
      return apiError("INTERNAL_ERROR", "Unable to update subscription plan.", 500);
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

    return NextResponse.json(
      { data: { plan: mapPlanRow(updatedPlan) } },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  return apiError("BAD_REQUEST", "Unsupported update kind.", 400);
}
