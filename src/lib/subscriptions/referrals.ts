import crypto from "node:crypto";
import { isSubscriptionSchemaMissingError } from "@/lib/subscriptions/entitlements";
import type { Database } from "@/types/database";
import type { SupabaseClient } from "@supabase/supabase-js";

const REFERRAL_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateReferralCodeCandidate(prefix: string = "SW"): string {
  const bytes = crypto.randomBytes(8);
  let body = "";
  for (let i = 0; i < 6; i += 1) {
    body += REFERRAL_ALPHABET[bytes[i] % REFERRAL_ALPHABET.length];
  }
  const cleanPrefix = prefix
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 4);
  return `${cleanPrefix || "SW"}${body}`;
}

export async function ensureBusinessReferralCode(
  adminClient: SupabaseClient<Database>,
  params: { businessId: string; businessName: string; actorId: string },
): Promise<{ referralCode: string; isActive: boolean } | null> {
  const { data: existing, error: existingErr } = await adminClient
    .from("business_referrals")
    .select("referral_code, is_active")
    .eq("business_id", params.businessId)
    .maybeSingle();

  if (isSubscriptionSchemaMissingError(existingErr)) {
    return null;
  }
  if (existing) {
    return {
      referralCode: existing.referral_code,
      isActive: existing.is_active,
    };
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = generateReferralCodeCandidate(
      params.businessName.slice(0, 3) || "SW",
    );
    const { data: inserted, error: insertErr } = await adminClient
      .from("business_referrals")
      .insert({
        business_id: params.businessId,
        referral_code: candidate,
        created_by: params.actorId,
        is_active: true,
      })
      .select("referral_code, is_active")
      .single();

    if (!insertErr && inserted) {
      return {
        referralCode: inserted.referral_code,
        isActive: inserted.is_active,
      };
    }
    if (insertErr && insertErr.code !== "23505") {
      throw new Error(insertErr.message);
    }
  }

  throw new Error("Unable to allocate unique referral code.");
}

export async function attributeBusinessReferral(
  adminClient: SupabaseClient<Database>,
  params: {
    referralCode: string;
    referredBusinessId: string;
    referredOwnerId: string;
  },
): Promise<{ attributed: boolean; reason: string }> {
  const normalized = params.referralCode.trim().toUpperCase();
  if (!/^[A-Z0-9]{6,20}$/.test(normalized)) {
    return { attributed: false, reason: "invalid_format" };
  }

  const { data: refRow, error: refErr } = await adminClient
    .from("business_referrals")
    .select("business_id, created_by, is_active")
    .eq("referral_code", normalized)
    .maybeSingle();

  if (isSubscriptionSchemaMissingError(refErr)) {
    return { attributed: false, reason: "schema_unavailable" };
  }
  if (refErr || !refRow || !refRow.is_active) {
    return { attributed: false, reason: "code_not_found" };
  }
  if (refRow.business_id === params.referredBusinessId) {
    return { attributed: false, reason: "self_business_rejected" };
  }

  // Also check referrer business ownership so an owner cannot refer themselves
  const { data: referrerBiz } = await adminClient
    .from("businesses")
    .select("owner_id")
    .eq("id", refRow.business_id)
    .maybeSingle();

  if (referrerBiz && referrerBiz.owner_id === params.referredOwnerId) {
    return { attributed: false, reason: "self_owner_rejected" };
  }

  const { error: convErr } = await adminClient
    .from("referral_conversions")
    .insert({
      referrer_business_id: refRow.business_id,
      referred_business_id: params.referredBusinessId,
      referred_owner_id: params.referredOwnerId,
      referral_code: normalized,
      status: "registered",
    });

  if (convErr) {
    if (convErr.code === "23505") {
      return { attributed: false, reason: "already_attributed" };
    }
    return { attributed: false, reason: "attribution_failed" };
  }

  return { attributed: true, reason: "attributed" };
}

export async function markReferralActivatedIfEligible(
  adminClient: SupabaseClient<Database>,
  referredBusinessId: string,
): Promise<void> {
  const { error } = await adminClient
    .from("referral_conversions")
    .update({
      status: "activated",
      activated_at: new Date().toISOString(),
    })
    .eq("referred_business_id", referredBusinessId)
    .eq("status", "registered");

  if (error && !isSubscriptionSchemaMissingError(error)) {
    console.error("[referrals] Activation update failed:", error.message);
  }
}

export async function markReferralPaidConversionIfEligible(
  adminClient: SupabaseClient<Database>,
  referredBusinessId: string,
): Promise<void> {
  const { error } = await adminClient
    .from("referral_conversions")
    .update({
      status: "converted_paid",
      converted_at: new Date().toISOString(),
    })
    .eq("referred_business_id", referredBusinessId)
    .in("status", ["registered", "activated"]);

  if (error && !isSubscriptionSchemaMissingError(error)) {
    console.error("[referrals] Paid conversion update failed:", error.message);
  }
}
