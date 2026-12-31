import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiPlatformAdmin } from "@/lib/auth/guards";
import { adminOverrideBusinessSubscription } from "@/lib/subscriptions/lifecycle";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { uuidSchema } from "@/schemas/common";
import { adminSubscriptionOverrideSchema } from "@/schemas/subscription";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { user, errorResponse } = await requireApiPlatformAdmin();
  if (errorResponse || !user) {
    return errorResponse!;
  }

  const { businessId } = await context.params;
  const bizCheck = uuidSchema.safeParse(businessId);
  if (!bizCheck.success) {
    return apiPrivateError("BAD_REQUEST", "Invalid business ID.", 400);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiPrivateError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = adminSubscriptionOverrideSchema.safeParse(body);
  if (!parsed.success) {
    return apiPrivateError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Invalid override details.",
      400,
    );
  }

  try {
    const admin = createSupabaseAdminClient();
    const result = await adminOverrideBusinessSubscription(admin, {
      businessId: bizCheck.data,
      adminUserId: user.id,
      planSlug: parsed.data.planSlug,
      billingInterval: parsed.data.billingInterval,
      status: parsed.data.status,
      periodDays: parsed.data.periodDays,
      reason: parsed.data.reason,
    });
    return apiPrivateSuccess(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Override failed.";
    if (msg.includes("NOT_FOUND")) {
      return apiPrivateError("NOT_FOUND", msg, 404);
    }
    console.error("[admin/saas/override] Failed:", err);
    return apiPrivateError("INTERNAL_ERROR", "Unable to override subscription.", 500);
  }
}
