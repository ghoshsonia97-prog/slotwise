import { NextResponse } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import {
  DEFAULT_BILLING_SETTINGS,
  FALLBACK_STARTER_PLAN,
  isSubscriptionSchemaMissingError,
  mapPlanRow,
} from "@/lib/subscriptions/entitlements";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function GET() {
  const supabase = await createSupabaseServerClient();

  const [plansRes, settingsRes] = await Promise.all([
    supabase
      .from("subscription_plans")
      .select("*")
      .eq("is_active", true)
      .eq("is_public", true)
      .order("sort_order", { ascending: true }),
    supabase
      .from("platform_billing_settings")
      .select("default_trial_days, grace_period_days, enforce_plan_limits")
      .eq("id", true)
      .maybeSingle(),
  ]);

  if (
    isSubscriptionSchemaMissingError(plansRes.error) ||
    isSubscriptionSchemaMissingError(settingsRes.error)
  ) {
    return apiSuccess({
      schemaReady: false,
      plans: [FALLBACK_STARTER_PLAN],
      settings: DEFAULT_BILLING_SETTINGS,
    });
  }

  if (plansRes.error || settingsRes.error) {
    console.error(
      "[api/v1/plans] Configuration or query failure:",
      plansRes.error?.code ?? settingsRes.error?.code ?? "UNKNOWN",
    );
    return apiError(
      "INTERNAL_ERROR",
      "Unable to load subscription plans and billing settings.",
      500,
    );
  }

  const plans = (plansRes.data ?? []).map(mapPlanRow);
  const res = apiSuccess({
    schemaReady: true,
    plans: plans.length > 0 ? plans : [FALLBACK_STARTER_PLAN],
    settings: settingsRes.data
      ? {
          default_trial_days: Number(settingsRes.data.default_trial_days),
          grace_period_days: Number(settingsRes.data.grace_period_days),
          enforce_plan_limits: Boolean(settingsRes.data.enforce_plan_limits),
        }
      : DEFAULT_BILLING_SETTINGS,
  });

  return NextResponse.json(await res.json(), {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
