import type { NextRequest } from "next/server";
import { after } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import {
  enforceRateLimits,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import { flushPendingNotificationsSafely } from "@/lib/notifications/booking-events";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { rescheduleAppointmentSchema } from "@/schemas/booking";
import { uuidSchema } from "@/schemas/common";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ businessId: string; appointmentId: string }> },
) {
  const { businessId, appointmentId } = await context.params;
  const validAppointment = uuidSchema.safeParse(appointmentId);
  if (!validAppointment.success) {
    return apiPrivateError("BAD_REQUEST", "Invalid appointment identifier.", 400);
  }

  const { user, supabase, business, errorResponse } =
    await requireApiBusinessAccess(businessId);
  if (errorResponse || !user || !supabase || !business) {
    return errorResponse!;
  }

  if (business.status !== "active") {
    return apiPrivateError(
      "FORBIDDEN",
      "Appointments can only be rescheduled for verified active businesses.",
      403,
    );
  }

  const { ipHash, errorResponse: ipErr } = resolveRequiredClientIp(
    request.headers,
  );
  if (ipErr || !ipHash) {
    return ipErr!;
  }

  const admin = createSupabaseAdminClient();
  const limit = await enforceRateLimits(
    [
      {
        bucketKey: `apt-reschedule:user-10m:${user.id}:${ipHash}`,
        maxHits: 30,
        windowSeconds: 600,
        message: "Too many reschedule attempts. Please wait briefly.",
      },
    ],
    { adminClient: admin },
  );
  if (!limit.allowed && limit.response) {
    return limit.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiPrivateError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = rescheduleAppointmentSchema.safeParse(body);
  if (!parsed.success) {
    return apiPrivateError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Invalid reschedule details.",
      400,
      { issues: parsed.error.flatten().fieldErrors },
    );
  }

  // Verify the target appointment belongs to this tenant before calling privileged RPC.
  const { data: existing, error: fetchErr } = await supabase
    .from("appointments")
    .select("id, business_id, service_id, staff_id, status, booking_code, start_at")
    .eq("id", validAppointment.data)
    .eq("business_id", business.id)
    .maybeSingle();

  if (fetchErr) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to inspect appointment.", 500);
  }
  if (!existing) {
    return apiPrivateError("NOT_FOUND", "Appointment not found.", 404);
  }

  if (existing.status !== "pending" && existing.status !== "confirmed") {
    return apiPrivateError(
      "POLICY_VIOLATION",
      "Only pending or confirmed appointments can be rescheduled.",
      409,
    );
  }

  const { data: updated, error: rpcErr } = await admin.rpc(
    "reschedule_appointment",
    {
      p_appointment_id: existing.id,
      p_new_start_at: parsed.data.startAt,
      p_new_staff_id: parsed.data.staffId ?? undefined,
    },
  );

  if (rpcErr || !updated) {
    if (rpcErr?.code === "P0002") {
      return apiPrivateError("NOT_FOUND", rpcErr.message || "Appointment or business not found.", 404);
    }
    if (rpcErr?.code === "22023") {
      return apiPrivateError("BAD_REQUEST", rpcErr.message || "Invalid reschedule time window.", 400);
    }
    if (rpcErr?.code === "23P01") {
      return apiPrivateError(
        "SLOT_CONFLICT",
        rpcErr.message || "The requested time slot conflicts with an existing booking or shift.",
        409,
      );
    }
    return apiPrivateError(
      "INTERNAL_ERROR",
      "Unable to reschedule appointment right now.",
      500,
    );
  }

  await admin.from("audit_logs").insert({
    business_id: business.id,
    actor_id: user.id,
    action: "appointment.rescheduled",
    target_type: "appointment",
    target_id: existing.id,
    metadata: {
      bookingCode: existing.booking_code,
      previousStartAt: existing.start_at,
      newStartAt: parsed.data.startAt,
      staffId: parsed.data.staffId ?? existing.staff_id,
    },
  });

  try {
    after(() => flushPendingNotificationsSafely({ limit: 5 }));
  } catch {
    void flushPendingNotificationsSafely({ limit: 5 });
  }

  return apiPrivateSuccess({ appointment: updated });
}
