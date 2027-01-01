import type { NextRequest } from "next/server";
import {
  apiPrivateError,
  apiPrivateSuccess,
  formatFieldValidationSummary,
} from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { updateServiceSchema } from "@/schemas/business";
import { uuidSchema } from "@/schemas/common";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ businessId: string; serviceId: string }> },
) {
  const { businessId, serviceId } = await context.params;
  const validServiceId = uuidSchema.safeParse(serviceId);
  if (!validServiceId.success) {
    return apiPrivateError("BAD_REQUEST", "Invalid service identifier.", 400);
  }

  const { user, supabase, business, errorResponse } =
    await requireApiBusinessAccess(businessId, {
      requireOwner: true,
      requireActiveBusiness: true,
    });
  if (errorResponse || !supabase || !business || !user) {
    return errorResponse!;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiPrivateError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = updateServiceSchema.safeParse(body);
  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    return apiPrivateError(
      "BAD_REQUEST",
      formatFieldValidationSummary(fieldErrors),
      400,
      { issues: fieldErrors },
    );
  }

  const d = parsed.data;
  const updateFields = {
    ...(d.name !== undefined ? { name: d.name } : {}),
    ...(d.description !== undefined ? { description: d.description } : {}),
    ...(d.durationMinutes !== undefined
      ? { duration_minutes: d.durationMinutes }
      : {}),
    ...(d.bufferBeforeMinutes !== undefined
      ? { buffer_before_minutes: d.bufferBeforeMinutes }
      : {}),
    ...(d.bufferAfterMinutes !== undefined
      ? { buffer_after_minutes: d.bufferAfterMinutes }
      : {}),
    ...(d.price !== undefined ? { price: d.price } : {}),
    ...(d.currency !== undefined ? { currency: d.currency } : {}),
    ...(d.mode !== undefined ? { mode: d.mode } : {}),
    ...(d.queuePrefix !== undefined ? { queue_prefix: d.queuePrefix } : {}),
    ...(d.isActive !== undefined ? { is_active: d.isActive } : {}),
  };

  const { data: service, error } = await supabase
    .from("services")
    .update(updateFields)
    .eq("id", validServiceId.data)
    .eq("business_id", business.id)
    .select("*")
    .maybeSingle();

  if (error) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to update service.", 500);
  }

  if (!service) {
    return apiPrivateError("NOT_FOUND", "Service not found.", 404);
  }

  const admin = createSupabaseAdminClient();
  await admin.from("audit_logs").insert({
    business_id: business.id,
    actor_id: user.id,
    action: "service.updated",
    target_type: "service",
    target_id: service.id,
    metadata: { isActive: service.is_active },
  });

  return apiPrivateSuccess({ service });
}
