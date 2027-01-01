import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { uuidSchema } from "@/schemas/common";

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ businessId: string; closureId: string }> },
) {
  const { businessId, closureId } = await context.params;
  const validClosureId = uuidSchema.safeParse(closureId);
  if (!validClosureId.success) {
    return apiPrivateError("BAD_REQUEST", "Invalid closure identifier.", 400);
  }

  const { user, supabase, business, errorResponse } =
    await requireApiBusinessAccess(businessId, {
      requireOwner: true,
      requireActiveBusiness: true,
    });
  if (errorResponse || !supabase || !business || !user) {
    return errorResponse!;
  }

  const { data: deleted, error } = await supabase
    .from("business_closures")
    .delete()
    .eq("id", validClosureId.data)
    .eq("business_id", business.id)
    .select("id")
    .maybeSingle();

  if (error) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to remove closure.", 500);
  }

  if (!deleted) {
    return apiPrivateError("NOT_FOUND", "Closure not found.", 404);
  }

  const admin = createSupabaseAdminClient();
  await admin.from("audit_logs").insert({
    business_id: business.id,
    actor_id: user.id,
    action: "business.closure_removed",
    target_type: "business_closure",
    target_id: deleted.id,
  });

  return apiPrivateSuccess({ removedId: deleted.id });
}
