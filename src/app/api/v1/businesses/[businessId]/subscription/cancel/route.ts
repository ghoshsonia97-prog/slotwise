import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { cancelBusinessSubscription } from "@/lib/subscriptions/lifecycle";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { cancelSubscriptionSchema } from "@/schemas/subscription";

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

  let body: unknown = {};
  try {
    const text = await request.text();
    if (text.trim().length > 0) body = JSON.parse(text);
  } catch {
    return apiPrivateError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = cancelSubscriptionSchema.safeParse(body);
  if (!parsed.success) {
    return apiPrivateError("BAD_REQUEST", "Invalid cancellation request.", 400);
  }

  try {
    const admin = createSupabaseAdminClient();
    const result = await cancelBusinessSubscription(admin, {
      businessId: business.id,
      actorId: user.id,
      immediate: parsed.data.immediate,
      reason: parsed.data.reason,
    });
    return apiPrivateSuccess(result);
  } catch (err) {
    console.error("[subscription/cancel] Failed:", err);
    return apiPrivateError("INTERNAL_ERROR", "Unable to cancel subscription.", 500);
  }
}
