import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { updateBusinessHoursSchema } from "@/schemas/business";

export async function PUT(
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

  const parsed = updateBusinessHoursSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message ?? "Invalid operating hours.";
    return apiPrivateError("BAD_REQUEST", firstIssue, 400, {
      issues: parsed.error.flatten().fieldErrors,
    });
  }

  const days = new Set(parsed.data.hours.map((h) => h.dayOfWeek));
  if (days.size !== 7) {
    return apiPrivateError(
      "BAD_REQUEST",
      "Each day of the week (Sunday through Saturday) must appear exactly once.",
      400,
    );
  }

  const rows = parsed.data.hours.map((h) => ({
    business_id: business.id,
    day_of_week: h.dayOfWeek,
    is_closed: h.isClosed,
    open_time: h.isClosed ? null : (h.openTime ?? null),
    close_time: h.isClosed ? null : (h.closeTime ?? null),
  }));

  const { data: updatedHours, error } = await supabase
    .from("business_hours")
    .upsert(rows, { onConflict: "business_id,day_of_week" })
    .select("id, day_of_week, is_closed, open_time, close_time")
    .order("day_of_week", { ascending: true });

  if (error) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to update operating hours.", 500);
  }

  const admin = createSupabaseAdminClient();
  await admin.from("audit_logs").insert({
    business_id: business.id,
    actor_id: user.id,
    action: "business.hours_updated",
    target_type: "business",
    target_id: business.id,
    metadata: { daysUpdated: 7 },
  });

  return apiPrivateSuccess({ hours: updatedHours ?? [] });
}
