import type { NextRequest } from "next/server";
import { after } from "next/server";
import {
  apiError,
  apiSuccess,
  formatFieldValidationSummary,
} from "@/lib/api-response";
import {
  enforceRateLimits,
  hashRateLimitValue,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import {
  enqueueBookingCreatedNotifications,
  flushPendingNotificationsSafely,
} from "@/lib/notifications/booking-events";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  evaluateMonthlyAppointmentQuota,
  loadBusinessSubscriptionOverview,
} from "@/lib/subscriptions/entitlements";
import { createBookingSchema } from "@/schemas/booking";

const BOOKING_FIELD_LABELS: Record<string, string> = {
  businessId: "Business",
  serviceId: "Service",
  staffId: "Staff member",
  startAt: "Time slot",
  customerName: "Full name",
  customerEmail: "Email address",
  customerPhone: "Phone number",
  notes: "Notes",
};

export async function POST(request: NextRequest) {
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
        bucketKey: `book:ip-1m:${ipHash}`,
        maxHits: 10,
        windowSeconds: 60,
        message: "Too many booking attempts. Please wait a minute and try again.",
      },
      {
        bucketKey: `book:ip-1h:${ipHash}`,
        maxHits: 30,
        windowSeconds: 3600,
        message:
          "Hourly booking limit reached from your connection. Please try again later.",
      },
    ],
    { adminClient: admin },
  );
  if (!ipLimit.allowed && ipLimit.response) {
    return ipLimit.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = createBookingSchema.safeParse(body);
  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    return apiError(
      "BAD_REQUEST",
      formatFieldValidationSummary(fieldErrors, BOOKING_FIELD_LABELS),
      400,
      { issues: fieldErrors },
    );
  }

  const input = parsed.data;
  const supabase = await createSupabaseServerClient();

  const [
    {
      data: { user },
    },
    { data: business, error: bizError },
  ] = await Promise.all([
    supabase.auth.getUser(),
    supabase
      .from("public_businesses")
      .select("id, name, slug, timezone, require_account_for_booking")
      .eq("id", input.businessId)
      .maybeSingle(),
  ]);

  if (bizError) {
    return apiError("INTERNAL_ERROR", "Unable to verify business.", 500);
  }

  if (!business || !business.id) {
    return apiError(
      "NOT_FOUND",
      "This business is not active or cannot accept bookings.",
      404,
    );
  }

  if (business.require_account_for_booking && !user) {
    return apiError(
      "UNAUTHORIZED",
      "Please sign in with a customer account before booking at this business.",
      401,
    );
  }

  const emailHash = hashRateLimitValue(input.customerEmail);
  const bookingTargetRules = [
    {
      bucketKey: `book:ip-biz-10m:${ipHash}:${business.id}`,
      maxHits: 6,
      windowSeconds: 600,
      message:
        "Too many booking attempts for this business. Please wait a few minutes and try again.",
    },
    {
      bucketKey: `book:email-10m:${emailHash}`,
      maxHits: 4,
      windowSeconds: 600,
      message:
        "Too many booking requests for this email address. Please wait a few minutes before booking again.",
    },
    {
      bucketKey: `book:email-24h:${emailHash}`,
      maxHits: 12,
      windowSeconds: 86400,
      message:
        "Daily booking limit reached for this email address. Please try again tomorrow.",
    },
  ];

  const targetLimit = await enforceRateLimits(bookingTargetRules, {
    adminClient: admin,
  });
  if (!targetLimit.allowed && targetLimit.response) {
    return targetLimit.response;
  }

  const { data: fullBiz } = await admin
    .from("businesses")
    .select("owner_id, timezone")
    .eq("id", input.businessId)
    .maybeSingle();

  if (fullBiz) {
    const subOverview = await loadBusinessSubscriptionOverview(
      admin,
      input.businessId,
      fullBiz.owner_id,
      fullBiz.timezone,
    );
    const apptQuota = evaluateMonthlyAppointmentQuota({
      entitlements: subOverview.entitlements,
      monthlyAppointments: subOverview.usage.monthlyAppointments,
      enforcePlanLimits: subOverview.settings.enforce_plan_limits,
    });
    if (!apptQuota.allowed) {
      return apiError(
        "POLICY_VIOLATION",
        "This business has reached its monthly booking allowance on its current plan.",
        409,
      );
    }
  }

  const { data: appointment, error: rpcError } = await admin.rpc(
    "book_appointment",
    {
      p_business_id: input.businessId,
      p_service_id: input.serviceId,
      p_staff_id: input.staffId,
      p_customer_id: user?.id ?? null,
      p_customer_name: input.customerName,
      p_customer_email: input.customerEmail,
      p_customer_phone: input.customerPhone,
      p_start_at: input.startAt,
      p_notes: input.notes,
    },
  );

  if (rpcError) {
    if (rpcError.code === "23P01" || rpcError.message.includes("SLOT_CONFLICT")) {
      return apiError(
        "SLOT_CONFLICT",
        "That time slot is no longer available. Please choose another slot.",
        409,
      );
    }
    if (rpcError.code === "22023") {
      return apiError("BAD_REQUEST", rpcError.message, 400);
    }
    if (rpcError.code === "P0002") {
      return apiError("NOT_FOUND", rpcError.message, 404);
    }
    return apiError("INTERNAL_ERROR", "Unable to confirm your booking.", 500);
  }

  await admin.from("audit_logs").insert({
    business_id: business.id,
    actor_id: user?.id ?? null,
    action: "appointment.booked",
    target_type: "appointment",
    target_id: appointment.id,
    metadata: {
      bookingCode: appointment.booking_code,
      status: appointment.status,
      isGuest: !user,
    },
  });

  try {
    await enqueueBookingCreatedNotifications(
      {
        appointmentId: appointment.id,
        businessId: business.id,
        bookingCode: appointment.booking_code,
        serviceName: appointment.service_name_snapshot,
        startAt: appointment.start_at,
        status: appointment.status,
        customerName: appointment.customer_name,
      },
      admin,
    );
  } catch (notifyErr) {
    console.error("[bookings] Notification enqueue failed:", notifyErr);
  }

  try {
    after(() => flushPendingNotificationsSafely({ limit: 10 }));
  } catch {
    void flushPendingNotificationsSafely({ limit: 10 });
  }

  return apiSuccess(
    {
      booking: {
        id: appointment.id,
        bookingCode: appointment.booking_code,
        checkinToken: (appointment.checkin_token as string | null) ?? null,
        status: appointment.status,
        serviceName: appointment.service_name_snapshot,
        price: appointment.price_snapshot,
        currency: appointment.currency_snapshot,
        startAt: appointment.start_at,
        endAt: appointment.end_at,
        timezone: business.timezone,
        customerName: appointment.customer_name,
        customerEmail: appointment.customer_email,
        customerPhone: appointment.customer_phone,
        notes: appointment.notes,
        businessName: business.name,
        businessSlug: business.slug,
      },
    },
    201,
  );
}
