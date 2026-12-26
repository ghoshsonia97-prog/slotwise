import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { isSubscriptionSchemaMissingError } from "@/lib/subscriptions/entitlements";
import { ensureBusinessReferralCode } from "@/lib/subscriptions/referrals";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { businessId } = await context.params;
  const { business, membership, errorResponse } =
    await requireApiBusinessAccess(businessId, { requireOwner: true });
  if (errorResponse || !business || !membership) {
    return errorResponse!;
  }

  const admin = createSupabaseAdminClient();
  const [refRes, convRes] = await Promise.all([
    admin
      .from("business_referrals")
      .select("referral_code, is_active, created_at")
      .eq("business_id", business.id)
      .maybeSingle(),
    admin
      .from("referral_conversions")
      .select(
        "id, referral_code, status, activated_at, converted_at, created_at",
      )
      .eq("referrer_business_id", business.id)
      .order("created_at", { ascending: false })
      .limit(50),
  ]);

  if (
    isSubscriptionSchemaMissingError(refRes.error) ||
    isSubscriptionSchemaMissingError(convRes.error)
  ) {
    return apiPrivateSuccess({
      schemaReady: false,
      isOwner: true,
      referral: null,
      conversions: [],
    });
  }

  return apiPrivateSuccess({
    schemaReady: true,
    isOwner: true,
    referral: refRes.data ?? null,
    conversions: convRes.data ?? [],
  });
}

export async function POST(
  _request: NextRequest,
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

  try {
    const admin = createSupabaseAdminClient();
    const referral = await ensureBusinessReferralCode(admin, {
      businessId: business.id,
      businessName: business.name,
      actorId: user.id,
    });
    if (!referral) {
      return apiPrivateError(
        "INTERNAL_ERROR",
        "Referral schema is not yet initialized on this database.",
        503,
      );
    }
    return apiPrivateSuccess({ referral }, 201);
  } catch (err) {
    console.error("[referrals/post] Failed:", err);
    return apiPrivateError("INTERNAL_ERROR", "Unable to generate referral code.", 500);
  }
}
