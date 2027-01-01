import type { NextRequest } from "next/server";
import { after } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import {
  canTransitionAppointmentStatus,
  getAppointmentStatusBadge,
  isPendingPaymentStatus,
} from "@/lib/constants/business";
import {
  enqueueAppointmentStatusNotifications,
  flushPendingNotificationsSafely,
} from "@/lib/notifications/booking-events";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { updateAppointmentStatusSchema } from "@/schemas/business";
import { uuidSchema } from "@/schemas/common";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ businessId: string; appointmentId: string }> },
) {
  const { businessId, appointmentId } = await context.params;
  const validAptId = uuidSchema.safeParse(appointmentId);
  if (!validAptId.success) {
    return apiPrivateError("BAD_REQUEST", "Invalid appointment identifier.", 400);
  }

  const { user, supabase, business, errorResponse } =
    await requireApiBusinessAccess(businessId, {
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

  const parsed = updateAppointmentStatusSchema.safeParse(body);
  if (!parsed.success) {
    return apiPrivateError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Invalid appointment status.",
      400,
      { issues: parsed.error.flatten().fieldErrors },
    );
  }

  const { data: existing, error: fetchError } = await supabase
    .from("appointments")
    .select("id, status")
    .eq("id", validAptId.data)
    .eq("business_id", business.id)
    .maybeSingle();

  if (fetchError) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to inspect appointment.", 500);
  }

  if (!existing) {
    return apiPrivateError("NOT_FOUND", "Appointment not found.", 404);
  }

  const nowIso = new Date().toISOString();
  const nextStatus = parsed.data.status;

  if (isPendingPaymentStatus(existing.status)) {
    return apiPrivateError(
      "POLICY_VIOLATION",
      "Pending-payment appointments cannot be changed manually until payment is verified or expires.",
      409,
    );
  }

  if (existing.status === nextStatus) {
    return apiPrivateError(
      "POLICY_VIOLATION",
      `Appointment is already marked as ${getAppointmentStatusBadge(nextStatus).label}.`,
      409,
    );
  }

  if (!canTransitionAppointmentStatus(existing.status, nextStatus)) {
    return apiPrivateError(
      "POLICY_VIOLATION",
      `Cannot transition appointment from ${getAppointmentStatusBadge(existing.status).label} to ${getAppointmentStatusBadge(nextStatus).label}.`,
      409,
    );
  }

  const { data: updated, error: updateError } = await supabase
    .from("appointments")
    .update({
      status: nextStatus,
      ...(nextStatus === "checked_in" ? { checked_in_at: nowIso } : {}),
      ...(nextStatus === "in_progress" ? { started_at: nowIso } : {}),
      ...(nextStatus === "completed" ? { completed_at: nowIso } : {}),
      ...(nextStatus === "cancelled"
        ? {
            cancelled_at: nowIso,
            cancelled_by: user.id,
            cancellation_reason: parsed.data.cancellationReason ?? null,
          }
        : {}),
    })
    .eq("id", existing.id)
    .eq("business_id", business.id)
    .eq("status", existing.status)
    .select("*")
    .maybeSingle();

  if (updateError) {
    if (updateError.code === "42501") {
      return apiPrivateError(
        "FORBIDDEN",
        "Insufficient privileges to modify this appointment status.",
        403,
      );
    }
    return apiPrivateError("INTERNAL_ERROR", "Unable to update appointment status.", 500);
  }

  if (!updated) {
    return apiPrivateError(
      "POLICY_VIOLATION",
      "Appointment status was updated by another request. Please refresh and try again.",
      409,
    );
  }

  const admin = createSupabaseAdminClient();
  await admin.from("audit_logs").insert({
    business_id: business.id,
    actor_id: user.id,
    action: "appointment.status_updated",
    target_type: "appointment",
    target_id: existing.id,
    metadata: {
      previousStatus: existing.status,
      nextStatus,
    },
  });

  try {
    await enqueueAppointmentStatusNotifications(
      {
        appointmentId: existing.id,
        businessId: business.id,
        previousStatus: existing.status,
        nextStatus,
        cancellationReason: parsed.data.cancellationReason ?? null,
      },
      admin,
    );
  } catch (notifyErr) {
    console.error("[status] Notification enqueue failed:", notifyErr);
  }

  try {
    after(() => flushPendingNotificationsSafely({ limit: 10 }));
  } catch {
    void flushPendingNotificationsSafely({ limit: 10 });
  }

  return apiPrivateSuccess({ appointment: updated });
}
