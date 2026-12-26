import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import {
  enforceRateLimits,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import { changeBusinessSubscriptionPlan } from "@/lib/subscriptions/lifecycle";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { changeSubscriptionPlanSchema } from "@/schemas/subscription";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { businessId } = await context.params;
  const { user, business, errorResponse } = await requireApiBusinessAccess(
    businessId,
    { requireOwner: true },
  );
  if (errorResponse || !user || !business) {
    return errorResponse!;
  }

  const admin = createSupabaseAdminClient();
  const { ipHash, errorResponse: ipErr } = resolveRequiredClientIp(
    request.headers,
  );
  if (ipErr || !ipHash) {
    ipErr?.headers.set("Cache-Control", "private, no-store");
    return ipErr!;
  }

  const limit = await enforceRateLimits(
    [
      {
        bucketKey: `sub-change:biz-10m:${business.id}:${ipHash}`,
        maxHits: 12,
        windowSeconds: 600,
        message: "Too many subscription updates. Please wait briefly.",
      },
    ],
    { adminClient: admin },
  );
  if (!limit.allowed && limit.response) {
    limit.response.headers.set("Cache-Control", "private, no-store");
    return limit.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiPrivateError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = changeSubscriptionPlanSchema.safeParse(body);
  if (!parsed.success) {
    return apiPrivateError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Invalid subscription plan request.",
      400,
    );
  }

  try {
    const result = await changeBusinessSubscriptionPlan(admin, {
      businessId: business.id,
      ownerId: business.owner_id,
      actorId: user.id,
      planSlug: parsed.data.planSlug,
      billingInterval: parsed.data.billingInterval,
    });
    return apiPrivateSuccess(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Plan update failed.";
    if (msg.includes("PLAN_NOT_FOUND") || msg.includes("SUBSCRIPTION_NOT_FOUND")) {
      return apiPrivateError("NOT_FOUND", msg, 404);
    }
    console.error("[subscription/change-plan] Failed:", err);
    return apiPrivateError("INTERNAL_ERROR", "Unable to update subscription plan.", 500);
  }
}
