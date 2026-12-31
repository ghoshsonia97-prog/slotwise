import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import {
  buildBookingPassIpRule,
  isValidBookingPassToken,
} from "@/lib/bookings/pass-rate-limit";
import { isPendingPaymentStatus } from "@/lib/constants/business";
import {
  enforceRateLimits,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ checkinToken: string }> },
) {
  const { ipHash, errorResponse: ipErrorResponse } = resolveRequiredClientIp(
    request.headers,
  );
  if (ipErrorResponse || !ipHash) {
    ipErrorResponse?.headers.set("Cache-Control", "private, no-store");
    return ipErrorResponse!;
  }

  const admin = createSupabaseAdminClient();
  const ipLimit = await enforceRateLimits([buildBookingPassIpRule(ipHash)], {
    adminClient: admin,
  });
  if (!ipLimit.allowed && ipLimit.response) {
    ipLimit.response.headers.set("Cache-Control", "private, no-store");
    return ipLimit.response;
  }

  const { checkinToken } = await context.params;
  if (!isValidBookingPassToken(checkinToken)) {
    return apiPrivateError("BAD_REQUEST", "Invalid booking reference token.", 400);
  }

  const { data: apt, error } = await admin
    .from("appointments")
    .select(
      "id, business_id, booking_code, status, service_name_snapshot, price_snapshot, currency_snapshot, start_at, end_at, customer_name, notes, cancellation_reason",
    )
    .eq("checkin_token", checkinToken)
    .maybeSingle();

  if (error) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to load booking pass.", 500);
  }

  if (!apt || isPendingPaymentStatus(apt.status)) {
    return apiPrivateError("NOT_FOUND", "Booking pass not found.", 404);
  }

  const { data: business } = await admin
    .from("businesses")
    .select("name, slug, timezone, address_line1, city, state, phone")
    .eq("id", apt.business_id)
    .maybeSingle();

  return apiPrivateSuccess({
    pass: {
      bookingCode: apt.booking_code,
      status: apt.status,
      serviceName: apt.service_name_snapshot,
      price: apt.price_snapshot,
      currency: apt.currency_snapshot,
      startAt: apt.start_at,
      endAt: apt.end_at,
      customerName: apt.customer_name,
      notes: apt.notes,
      cancellationReason: apt.cancellation_reason,
      business: business ?? null,
    },
  });
}
