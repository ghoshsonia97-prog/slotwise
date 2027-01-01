import type { NextRequest } from "next/server";
import {
  apiPrivateError,
  apiPrivateSuccess,
  formatFieldValidationSummary,
} from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createBusinessClosureSchema } from "@/schemas/business";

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

  const parsed = createBusinessClosureSchema.safeParse(body);
  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    return apiPrivateError(
      "BAD_REQUEST",
      formatFieldValidationSummary(fieldErrors, {
        closureDate: "Closure date",
        reason: "Reason",
      }),
      400,
      { issues: fieldErrors },
    );
  }

  const { data: closure, error } = await supabase
    .from("business_closures")
    .insert({
      business_id: business.id,
      closure_date: parsed.data.closureDate,
      reason: parsed.data.reason,
    })
    .select("id, closure_date, reason, created_at")
    .single();

  if (error) {
    if (error.code === "23505") {
      return apiPrivateError(
        "SLOT_CONFLICT",
        "A closure is already scheduled for that date.",
        409,
      );
    }
    return apiPrivateError("INTERNAL_ERROR", "Unable to add closure date.", 500);
  }

  const admin = createSupabaseAdminClient();
  await admin.from("audit_logs").insert({
    business_id: business.id,
    actor_id: user.id,
    action: "business.closure_added",
    target_type: "business_closure",
    target_id: closure.id,
    metadata: { closureDate: closure.closure_date },
  });

  return apiPrivateSuccess({ closure }, 201);
}
