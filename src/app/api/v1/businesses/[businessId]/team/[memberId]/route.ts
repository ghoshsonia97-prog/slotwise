import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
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
    return apiError("BAD_REQUEST", "Invalid member identifier.", 400);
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
    return apiError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = updateTeamMemberSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Invalid member update payload.",
      400,
      { issues: parsed.error.flatten().fieldErrors },
    );
  }

  const d = parsed.data;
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
      return apiError("FORBIDDEN", error.message, 403);
    }
    return apiError("INTERNAL_ERROR", "Unable to update team member.", 500);
  }

  if (!updated) {
    return apiError("NOT_FOUND", "Team member not found.", 404);
  }

  const admin = createSupabaseAdminClient();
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

  return apiSuccess({ member: updated });
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ businessId: string; memberId: string }> },
) {
  const { businessId, memberId } = await context.params;
  const validMember = uuidSchema.safeParse(memberId);
  if (!validMember.success) {
    return apiError("BAD_REQUEST", "Invalid member identifier.", 400);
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
      return apiError("FORBIDDEN", error.message, 403);
    }
    if (error.code === "23503") {
      return apiError(
        "POLICY_VIOLATION",
        "This team member has existing appointments or queue records. Deactivate them instead of removing.",
        409,
      );
    }
    return apiError("INTERNAL_ERROR", "Unable to remove team member.", 500);
  }

  if (!deleted) {
    return apiError("NOT_FOUND", "Team member not found.", 404);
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

  return apiSuccess({ deletedId: deleted.id });
}
