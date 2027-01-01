import type { NextRequest } from "next/server";
import {
  apiPrivateError,
  apiPrivateSuccess,
  formatFieldValidationSummary,
} from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createServiceSchema } from "@/schemas/business";

const SERVICE_FIELD_LABELS: Record<string, string> = {
  name: "Service name",
  description: "Description",
  durationMinutes: "Duration",
  bufferBeforeMinutes: "Buffer before",
  bufferAfterMinutes: "Buffer after",
  price: "Price",
  currency: "Currency",
  mode: "Service mode",
  queuePrefix: "Queue prefix",
};

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { businessId } = await context.params;
  const { supabase, business, errorResponse } =
    await requireApiBusinessAccess(businessId);
  if (errorResponse || !supabase || !business) {
    return errorResponse!;
  }

  const { data: services, error } = await supabase
    .from("services")
    .select("*")
    .eq("business_id", business.id)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to load services.", 500);
  }

  return apiPrivateSuccess({ services: services ?? [] });
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { businessId } = await context.params;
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

  const parsed = createServiceSchema.safeParse(body);
  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    return apiPrivateError(
      "BAD_REQUEST",
      formatFieldValidationSummary(fieldErrors, SERVICE_FIELD_LABELS),
      400,
      { issues: fieldErrors },
    );
  }

  const input = parsed.data;
  const { data: service, error } = await supabase
    .from("services")
    .insert({
      business_id: business.id,
      name: input.name,
      description: input.description,
      duration_minutes: input.durationMinutes,
      buffer_before_minutes: input.bufferBeforeMinutes,
      buffer_after_minutes: input.bufferAfterMinutes,
      price: input.price,
      currency: input.currency,
      mode: input.mode,
      queue_prefix: input.queuePrefix,
      is_active: input.isActive,
    })
    .select("*")
    .single();

  if (error) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to create service.", 500);
  }

  const admin = createSupabaseAdminClient();
  await admin.from("audit_logs").insert({
    business_id: business.id,
    actor_id: user.id,
    action: "service.created",
    target_type: "service",
    target_id: service.id,
    metadata: { name: service.name, mode: service.mode },
  });

  return apiPrivateSuccess({ service }, 201);
}
