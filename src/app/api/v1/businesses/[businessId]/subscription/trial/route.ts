import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import {
  enforceRateLimits,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import { startBusinessTrial } from "@/lib/subscriptions/lifecycle";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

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

  if (business.owner_id !== user.id) {
    return apiPrivateError(
      "FORBIDDEN",
      "Only the primary business owner can claim the free trial.",
      403,
    );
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
        bucketKey: `sub-trial:user-1h:${user.id}`,
        maxHits: 6,
        windowSeconds: 3600,
        message: "Too many trial activation attempts. Please wait briefly.",
      },
    ],
    { adminClient: admin },
  );
  if (!limit.allowed && limit.response) {
    limit.response.headers.set("Cache-Control", "private, no-store");
    return limit.response;
  }

  try {
    const result = await startBusinessTrial(admin, {
      businessId: business.id,
      ownerId: user.id,
      planSlug: "professional",
    });

    if (!result.started) {
      const msg =
        result.reason === "owner_trial_already_used"
          ? "Your account has already used its one-time free trial."
          : result.reason === "active_paid_subscription"
            ? "This business already has an active paid subscription."
            : result.reason === "business_ineligible"
              ? "This business is not eligible for a free trial."
              : "A trial or active grace period is already in progress.";
      return apiPrivateError("POLICY_VIOLATION", msg, 409, { reason: result.reason });
    }

    return apiPrivateSuccess(result, 201);
  } catch (err) {
    console.error("[subscription/trial] Failed:", err);
    return apiPrivateError(
      "INTERNAL_ERROR",
      "Unable to activate free trial right now.",
      500,
    );
  }
}
