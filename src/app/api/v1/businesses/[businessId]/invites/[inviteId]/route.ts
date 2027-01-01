import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { uuidSchema } from "@/schemas/common";

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ businessId: string; inviteId: string }> },
) {
  const { businessId, inviteId } = await context.params;
  const validInvite = uuidSchema.safeParse(inviteId);
  if (!validInvite.success) {
    return apiPrivateError("BAD_REQUEST", "Invalid invitation identifier.", 400);
  }

  const { user, supabase, business, errorResponse } =
    await requireApiBusinessAccess(businessId, { requireOwner: true });
  if (errorResponse || !supabase || !business || !user) {
    return errorResponse!;
  }

  const { data: revoked, error } = await supabase
    .from("staff_invites")
    .update({ status: "revoked" })
    .eq("id", validInvite.data)
    .eq("business_id", business.id)
    .eq("status", "pending")
    .select("id, email, role, status")
    .maybeSingle();

  if (error) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to revoke invitation.", 500);
  }
  if (!revoked) {
    return apiPrivateError(
      "NOT_FOUND",
      "Pending invitation not found or already resolved.",
      404,
    );
  }

  const admin = createSupabaseAdminClient();
  await admin.from("audit_logs").insert({
    business_id: business.id,
    actor_id: user.id,
    action: "staff.invite_revoked",
    target_type: "staff_invite",
    target_id: revoked.id,
    metadata: { role: revoked.role },
  });

  return apiPrivateSuccess({ invite: revoked });
}
