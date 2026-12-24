import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { requireApiPlatformAdmin } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { isSubscriptionSchemaMissingError } from "@/lib/subscriptions/entitlements";
import { startBusinessTrial } from "@/lib/subscriptions/lifecycle";
import { markReferralActivatedIfEligible } from "@/lib/subscriptions/referrals";
import { adminUpdateBusinessStatusSchema } from "@/schemas/admin";
import { uuidSchema } from "@/schemas/common";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { user, supabase, errorResponse } = await requireApiPlatformAdmin();
  if (errorResponse || !user) {
    return errorResponse!;
  }

  const { businessId } = await context.params;
  const idCheck = uuidSchema.safeParse(businessId);
  if (!idCheck.success) {
    return apiError("BAD_REQUEST", "Invalid business ID.", 400);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = adminUpdateBusinessStatusSchema.safeParse(body);
  if (!parsed.success) {
    return apiError("BAD_REQUEST", "Validation failed.", 400, {
      issues: parsed.error.flatten().fieldErrors,
    });
  }

  const { data: existing, error: fetchError } = await supabase
    .from("businesses")
    .select("id, name, slug, status, owner_id")
    .eq("id", idCheck.data)
    .maybeSingle();

  if (fetchError) {
    return apiError("INTERNAL_ERROR", "Unable to look up business.", 500);
  }
  if (!existing) {
    return apiError("NOT_FOUND", "Business not found.", 404);
  }

  const nextStatus = parsed.data.status;
  const nowIso = new Date().toISOString();

  // User-scoped admin update: RLS businesses_update_owner_or_admin + protect_business_admin_fields
  // independently verify app_metadata.platform_role === 'admin' inside PostgreSQL.
  // Non-active statuses also set is_published = false to satisfy the DB invariant.
  const baseUpdate = {
    status: nextStatus,
    ...(nextStatus === "active"
      ? { approved_at: nowIso, approved_by: user.id }
      : {}),
  };

  let { data: updated, error: updateError } = await supabase
    .from("businesses")
    .update({
      ...baseUpdate,
      ...(nextStatus !== "active" ? { is_published: false } : {}),
    })
    .eq("id", existing.id)
    .select("*")
    .single();

  if (updateError?.code === "42703") {
    const fallback = await supabase
      .from("businesses")
      .update(baseUpdate)
      .eq("id", existing.id)
      .select("*")
      .single();
    updated = fallback.data;
    updateError = fallback.error;
  }

  if (updateError || !updated) {
    return apiError(
      "INTERNAL_ERROR",
      "Unable to update business status.",
      500,
    );
  }

  const actionMap = {
    active: "business.approved",
    suspended: "business.suspended",
    archived: "business.archived",
  } as const;

  const isNowLive = nextStatus === "active" && Boolean(updated.is_published);

  const admin = createSupabaseAdminClient();
  if (nextStatus === "active") {
    await markReferralActivatedIfEligible(admin, existing.id);
    try {
      await startBusinessTrial(admin, {
        businessId: existing.id,
        ownerId: existing.owner_id,
        planSlug: "professional",
      });
    } catch (trialErr) {
      const msg = trialErr instanceof Error ? trialErr.message : "";
      if (
        !isSubscriptionSchemaMissingError({ message: msg }) &&
        !msg.includes("does not exist")
      ) {
        console.error("[admin/status] Trial start notice:", msg);
      }
    }
  }
  await Promise.all([
    admin.from("audit_logs").insert({
      business_id: existing.id,
      actor_id: user.id,
      action: actionMap[nextStatus],
      target_type: "business",
      target_id: existing.id,
      metadata: {
        previousStatus: existing.status,
        newStatus: nextStatus,
        isPublished: Boolean(updated.is_published),
        reason: parsed.data.reason,
      },
    }),
    admin.from("notifications").insert({
      user_id: existing.owner_id,
      business_id: existing.id,
      type: actionMap[nextStatus],
      title:
        nextStatus === "active"
          ? isNowLive
            ? `${existing.name} is now live`
            : `${existing.name} has been verified`
          : `${existing.name} status updated to ${nextStatus}`,
      body:
        nextStatus === "active"
          ? isNowLive
            ? `Your business storefront (/b/${existing.slug}) has been approved and is publicly visible.`
            : `Your business (${existing.name}) is now active. Publish it from Business Settings whenever you are ready to accept public bookings.`
          : parsed.data.reason
            ? `Reason: ${parsed.data.reason}`
            : `A platform administrator updated your business status to ${nextStatus}.`,
      action_url:
        nextStatus === "active"
          ? isNowLive
            ? `/b/${existing.slug}`
            : `/dashboard/${existing.id}/settings`
          : "/account",
    }),
  ]);

  return apiSuccess({ business: updated });
}
