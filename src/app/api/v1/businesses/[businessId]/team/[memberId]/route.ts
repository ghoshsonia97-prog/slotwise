import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import {
  evaluateStaffSeatQuota,
  loadBusinessSubscriptionOverview,
} from "@/lib/subscriptions/entitlements";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { uuidSchema } from "@/schemas/common";
import { updateTeamMemberSchema } from "@/schemas/team";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ businessId: string; memberId: string }> },
) {
  const { businessId, memberId } = await context.params;
  const validMember = uuidSchema.safeParse(memberId);
  if (!validMember.success) {
    return apiPrivateError("BAD_REQUEST", "Invalid member identifier.", 400);
  }

  const { user, supabase, business, errorResponse } =
    await requireApiBusinessAccess(businessId, { requireOwner: true });
  if (errorResponse || !supabase || !business || !user) {
    return errorResponse!;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiPrivateError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = updateTeamMemberSchema.safeParse(body);
  if (!parsed.success) {
    return apiPrivateError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Invalid member update payload.",
      400,
      { issues: parsed.error.flatten().fieldErrors },
    );
  }

  const admin = createSupabaseAdminClient();
  const d = parsed.data;

  // Enforce team seat quotas before reactivating a deactivated member.
  if (d.isActive === true) {
    const { data: currentMember, error: currentErr } = await supabase
      .from("business_members")
      .select("id, is_active")
      .eq("id", validMember.data)
      .eq("business_id", business.id)
      .maybeSingle();

    if (currentErr) {
      return apiPrivateError("INTERNAL_ERROR", "Unable to inspect team member.", 500);
    }
    if (!currentMember) {
      return apiPrivateError("NOT_FOUND", "Team member not found.", 404);
    }
    if (!currentMember.is_active) {
      const subOverview = await loadBusinessSubscriptionOverview(
        admin,
        business.id,
        business.owner_id,
        business.timezone,
      );
      const seatQuota = evaluateStaffSeatQuota({
        entitlements: subOverview.entitlements,
        activeStaffCount: subOverview.usage.activeStaffCount,
        enforcePlanLimits: subOverview.settings.enforce_plan_limits,
      });
      if (!seatQuota.allowed) {
        return apiPrivateError(
          "POLICY_VIOLATION",
          `Your ${subOverview.effectivePlan.name} plan allows up to ${seatQuota.limit} active team member(s). Upgrade your plan before reactivating additional staff.`,
          403,
        );
      }
    }
  }

  const updateFields = {
    ...(d.displayName !== undefined ? { display_name: d.displayName } : {}),
    ...(d.jobTitle !== undefined ? { job_title: d.jobTitle } : {}),
    ...(d.counterLabel !== undefined ? { counter_label: d.counterLabel } : {}),
    ...(d.isActive !== undefined ? { is_active: d.isActive } : {}),
    ...(d.isAcceptingQueue !== undefined
      ? { is_accepting_queue: d.isAcceptingQueue }
      : {}),
  };

  // Executes under authenticated owner RLS so Migration 14A triggers enforce
  // primary owner, sole owner, and role immutability invariants in PostgreSQL.
  const { data: updated, error } = await supabase
    .from("business_members")
    .update(updateFields)
    .eq("id", validMember.data)
    .eq("business_id", business.id)
    .select(
      "id, business_id, user_id, role, display_name, job_title, counter_label, is_active, is_accepting_queue, updated_at",
    )
    .maybeSingle();

  if (error) {
    if (error.code === "42501" || error.code === "23514") {
      return apiPrivateError("FORBIDDEN", error.message, 403);
    }
    return apiPrivateError("INTERNAL_ERROR", "Unable to update team member.", 500);
  }

  if (!updated) {
    return apiPrivateError("NOT_FOUND", "Team member not found.", 404);
  }

  await admin.from("audit_logs").insert({
    business_id: business.id,
    actor_id: user.id,
    action: "staff.member_updated",
    target_type: "business_member",
    target_id: updated.id,
    metadata: {
      isActive: updated.is_active,
      isAcceptingQueue: updated.is_accepting_queue,
    },
  });

  return apiPrivateSuccess({ member: updated });
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ businessId: string; memberId: string }> },
) {
  const { businessId, memberId } = await context.params;
  const validMember = uuidSchema.safeParse(memberId);
  if (!validMember.success) {
    return apiPrivateError("BAD_REQUEST", "Invalid member identifier.", 400);
  }

  const { user, supabase, business, errorResponse } =
    await requireApiBusinessAccess(businessId, { requireOwner: true });
  if (errorResponse || !supabase || !business || !user) {
    return errorResponse!;
  }

  const { data: deleted, error } = await supabase
    .from("business_members")
    .delete()
    .eq("id", validMember.data)
    .eq("business_id", business.id)
    .select("id, user_id, role")
    .maybeSingle();

  if (error) {
    if (error.code === "42501" || error.code === "23514") {
      return apiPrivateError("FORBIDDEN", error.message, 403);
    }
    if (error.code === "23503") {
      return apiPrivateError(
        "POLICY_VIOLATION",
        "This team member has existing appointments or queue records. Deactivate them instead of removing.",
        409,
      );
    }
    return apiPrivateError("INTERNAL_ERROR", "Unable to remove team member.", 500);
  }

  if (!deleted) {
    return apiPrivateError("NOT_FOUND", "Team member not found.", 404);
  }

  const admin = createSupabaseAdminClient();
  await admin.from("audit_logs").insert({
    business_id: business.id,
    actor_id: user.id,
    action: "staff.member_removed",
    target_type: "business_member",
    target_id: deleted.id,
    metadata: { role: deleted.role },
  });

  return apiPrivateSuccess({ deletedId: deleted.id });
}
