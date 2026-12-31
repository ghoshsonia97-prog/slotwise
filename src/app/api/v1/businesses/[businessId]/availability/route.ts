import type { NextRequest } from "next/server";
import {
  apiError,
  apiPrivateSuccess,
  apiSuccess,
  formatFieldValidationSummary,
} from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import {
  enforceRateLimits,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import {
  isActiveSlotBlockingAppointment,
} from "@/lib/bookings/visibility";
import {
  computeAvailableSlots,
  getDayOfWeekFromIsoDate,
  getLocalDayUtcBounds,
} from "@/lib/domain/availability";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { availabilityQuerySchema } from "@/schemas/booking";
import { uuidSchema } from "@/schemas/common";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { businessId: slugOrId } = await context.params;
  const admin = createSupabaseAdminClient();
  const { ipHash, errorResponse: ipErrorResponse } = resolveRequiredClientIp(
    request.headers,
  );
  if (ipErrorResponse || !ipHash) {
    return ipErrorResponse!;
  }

  const ipLimit = await enforceRateLimits(
    [
      {
        bucketKey: `avail:ip-1m:${ipHash}`,
        maxHits: 60,
        windowSeconds: 60,
        message: "Too many availability lookups. Please pause briefly and try again.",
      },
    ],
    { adminClient: admin },
  );
  if (!ipLimit.allowed && ipLimit.response) {
    return ipLimit.response;
  }

  const searchParams = request.nextUrl.searchParams;

  const parsed = availabilityQuerySchema.safeParse({
    serviceId: searchParams.get("serviceId"),
    date: searchParams.get("date"),
    staffId: searchParams.get("staffId") || undefined,
  });

  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    return apiError(
      "BAD_REQUEST",
      formatFieldValidationSummary(fieldErrors, {
        serviceId: "Service",
        date: "Date",
        staffId: "Staff member",
      }),
      400,
      { issues: fieldErrors },
    );
  }

  const { serviceId, date, staffId } = parsed.data;
  const supabase = await createSupabaseServerClient();

  const isUuid = uuidSchema.safeParse(slugOrId).success;
  const bizQuery = supabase
    .from("public_businesses")
    .select(
      "id, name, slug, timezone, slot_interval_minutes, min_booking_notice_minutes, max_booking_advance_days",
    );

  const { data: publicBusiness, error: bizError } = await (isUuid
    ? bizQuery.eq("id", slugOrId)
    : bizQuery.eq("slug", slugOrId)
  ).maybeSingle();

  if (bizError) {
    return apiError("INTERNAL_ERROR", "Unable to load business availability.", 500);
  }

  let business = publicBusiness;
  let isPrivateMemberLookup = false;
  let memberClient: Awaited<ReturnType<typeof createSupabaseServerClient>> | null = null;

  // Permit authorized members of an unpublished active business to look up slots
  // for dashboard rescheduling (matching reschedule_appointment RPC rules).
  if (!business && isUuid) {
    const memberAccess = await requireApiBusinessAccess(slugOrId, {
      requireActiveBusiness: true,
    });
    if (!memberAccess.errorResponse && memberAccess.business && memberAccess.supabase) {
      business = {
        id: memberAccess.business.id,
        name: memberAccess.business.name,
        slug: memberAccess.business.slug,
        timezone: memberAccess.business.timezone,
        slot_interval_minutes: memberAccess.business.slot_interval_minutes,
        min_booking_notice_minutes: memberAccess.business.min_booking_notice_minutes,
        max_booking_advance_days: memberAccess.business.max_booking_advance_days,
      };
      isPrivateMemberLookup = true;
      memberClient = memberAccess.supabase;
    }
  }

  if (
    !business ||
    !business.id ||
    !business.timezone ||
    business.slot_interval_minutes === null ||
    business.min_booking_notice_minutes === null ||
    business.max_booking_advance_days === null
  ) {
    return apiError("NOT_FOUND", "Active business not found.", 404);
  }

  const bizIpLimit = await enforceRateLimits(
    [
      {
        bucketKey: `avail:ip-biz-1m:${ipHash}:${business.id}`,
        maxHits: 30,
        windowSeconds: 60,
        message:
          "Too many schedule refreshes for this business. Please pause briefly and try again.",
      },
    ],
    { adminClient: admin },
  );
  if (!bizIpLimit.allowed && bizIpLimit.response) {
    return bizIpLimit.response;
  }

  const dayOfWeek = getDayOfWeekFromIsoDate(date);
  const { startIso, endIso } = getLocalDayUtcBounds(date, business.timezone);

  const readClient = memberClient ?? supabase;
  const [serviceRes, hoursRes, closureRes, staffRes] = await Promise.all([
    readClient
      .from("services")
      .select(
        "id, name, duration_minutes, buffer_before_minutes, buffer_after_minutes, mode, is_active",
      )
      .eq("id", serviceId)
      .eq("business_id", business.id)
      .eq("is_active", true)
      .maybeSingle(),
    readClient
      .from("business_hours")
      .select("is_closed, open_time, close_time")
      .eq("business_id", business.id)
      .eq("day_of_week", dayOfWeek)
      .maybeSingle(),
    readClient
      .from("business_closures")
      .select("id")
      .eq("business_id", business.id)
      .eq("closure_date", date)
      .maybeSingle(),
    isPrivateMemberLookup
      ? readClient
          .from("business_members")
          .select("id, display_name")
          .eq("business_id", business.id)
          .eq("is_active", true)
      : supabase
          .from("public_business_staff")
          .select("id, display_name")
          .eq("business_id", business.id),
  ]);

  if (serviceRes.error || hoursRes.error || closureRes.error || staffRes.error) {
    return apiError("INTERNAL_ERROR", "Unable to query schedule data.", 500);
  }

  const service = serviceRes.data;
  if (!service) {
    return apiError("NOT_FOUND", "Selected service is unavailable.", 404);
  }

  if (service.mode === "queue_only") {
    return apiError(
      "BAD_REQUEST",
      "This service is available for walk-in queue only.",
      400,
    );
  }

  // Server-only non-PII read of occupied intervals & staff eligibility
  // (customer PII and other bookings are never returned to the client).
  // Uses payment-aware query with 42703 fallback when payment_expires_at is absent (pre-12B).
  const fetchAppointmentsRes = async () => {
    const withPayment = await admin
      .from("appointments")
      .select("staff_id, blocked_start_at, blocked_end_at, status, payment_expires_at" as "*")
      .eq("business_id", business.id)
      .not("status", "in", "(completed,cancelled,no_show)")
      .lt("blocked_start_at", endIso)
      .gt("blocked_end_at", startIso);

    if (withPayment.error?.code === "42703") {
      return admin
        .from("appointments")
        .select("staff_id, blocked_start_at, blocked_end_at, status")
        .eq("business_id", business.id)
        .in("status", ["pending", "confirmed", "checked_in", "in_progress"])
        .lt("blocked_start_at", endIso)
        .gt("blocked_end_at", startIso);
    }
    return withPayment;
  };

  const [staffSvcRes, allSchedulesRes, timeOffRes, appointmentsRes] =
    await Promise.all([
      admin
        .from("staff_services")
        .select("staff_id")
        .eq("business_id", business.id)
        .eq("service_id", service.id),
      admin
        .from("staff_schedules")
        .select("staff_id, day_of_week, start_time, end_time")
        .eq("business_id", business.id),
      admin
        .from("staff_time_off")
        .select("staff_id, start_at, end_at")
        .eq("business_id", business.id)
        .lt("start_at", endIso)
        .gt("end_at", startIso),
      fetchAppointmentsRes(),
    ]);

  if (
    staffSvcRes.error ||
    allSchedulesRes.error ||
    timeOffRes.error ||
    appointmentsRes.error
  ) {
    return apiError(
      "INTERNAL_ERROR",
      "Unable to compute available time slots.",
      500,
    );
  }

  const allSchedules = allSchedulesRes.data ?? [];
  const staffIdsWithAnySchedule = new Set(allSchedules.map((s) => s.staff_id));
  const staffSchedulesForDay = allSchedules.filter(
    (s) => s.day_of_week === dayOfWeek,
  );

  const nowMs = Date.now();
  const blockingAppointments = (
    (appointmentsRes.data ?? []) as unknown as Array<{
      staff_id: string;
      blocked_start_at: string;
      blocked_end_at: string;
      status: string;
      payment_expires_at?: string | null;
    }>
  ).filter((apt) => isActiveSlotBlockingAppointment(apt, nowMs));

  const slots = computeAvailableSlots({
    date,
    timezone: business.timezone,
    slotIntervalMinutes: business.slot_interval_minutes,
    minBookingNoticeMinutes: business.min_booking_notice_minutes,
    maxBookingAdvanceDays: business.max_booking_advance_days,
    service: {
      id: service.id,
      duration_minutes: service.duration_minutes,
      buffer_before_minutes: service.buffer_before_minutes,
      buffer_after_minutes: service.buffer_after_minutes,
      mode: service.mode,
    },
    hoursForDay: hoursRes.data ?? null,
    isClosedDate: Boolean(closureRes.data),
    staffMembers: (staffRes.data ?? []).filter(
      (s): s is { id: string; display_name: string } => Boolean(s.id),
    ),
    assignedStaffIdsForService: (staffSvcRes.data ?? []).map((r) => r.staff_id),
    staffSchedulesForDay,
    staffIdsWithAnySchedule,
    staffTimeOff: timeOffRes.data ?? [],
    existingAppointments: blockingAppointments,
    staffIdFilter: staffId ?? null,
  });

  const payload = {
    date,
    timezone: business.timezone,
    isClosed: Boolean(closureRes.data) || Boolean(hoursRes.data?.is_closed),
    slots,
  };

  return isPrivateMemberLookup ? apiPrivateSuccess(payload) : apiSuccess(payload);
}
