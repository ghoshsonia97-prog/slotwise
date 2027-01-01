import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import {
  EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER,
  VISIBLE_APPOINTMENT_STATUSES,
  countWithPaymentFilterFallback,
} from "@/lib/bookings/visibility";
import { UPCOMING_APPOINTMENT_STATUSES } from "@/lib/constants/business";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { businessId } = await context.params;
  const { supabase, membership, business, errorResponse } =
    await requireApiBusinessAccess(businessId);
  if (errorResponse || !supabase || !business || !membership) {
    return errorResponse!;
  }

  const nowIso = new Date().toISOString();

  const [
    categoryRes,
    totalRes,
    upcomingRes,
    completedRes,
    cancelledRes,
    upcomingListRes,
    servicesRes,
    hoursRes,
  ] = await Promise.all([
    business.category_id
      ? supabase
          .from("categories")
          .select("id, name, slug")
          .eq("id", business.category_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    countWithPaymentFilterFallback(
      () =>
        supabase
          .from("appointments")
          .select("id", { count: "exact", head: true })
          .eq("business_id", business.id)
          .in("status", [...VISIBLE_APPOINTMENT_STATUSES])
          .or(EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER),
      () =>
        supabase
          .from("appointments")
          .select("id", { count: "exact", head: true })
          .eq("business_id", business.id)
          .in("status", [...VISIBLE_APPOINTMENT_STATUSES]),
    ),
    supabase
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("business_id", business.id)
      .in("status", [...UPCOMING_APPOINTMENT_STATUSES])
      .gte("start_at", nowIso),
    supabase
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("business_id", business.id)
      .eq("status", "completed"),
    countWithPaymentFilterFallback(
      () =>
        supabase
          .from("appointments")
          .select("id", { count: "exact", head: true })
          .eq("business_id", business.id)
          .eq("status", "cancelled")
          .or(EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER),
      () =>
        supabase
          .from("appointments")
          .select("id", { count: "exact", head: true })
          .eq("business_id", business.id)
          .eq("status", "cancelled"),
    ),
    supabase
      .from("appointments")
      .select(
        "id, customer_name, customer_email, service_name_snapshot, start_at, end_at, status, booking_code",
      )
      .eq("business_id", business.id)
      .in("status", [...UPCOMING_APPOINTMENT_STATUSES])
      .gte("start_at", nowIso)
      .order("start_at", { ascending: true })
      .limit(5),
    supabase
      .from("services")
      .select("id", { count: "exact", head: true })
      .eq("business_id", business.id)
      .eq("is_active", true),
    supabase
      .from("business_hours")
      .select("day_of_week, is_closed, open_time, close_time")
      .eq("business_id", business.id)
      .order("day_of_week", { ascending: true }),
  ]);

  if (
    totalRes.error ||
    upcomingRes.error ||
    completedRes.error ||
    cancelledRes.error ||
    upcomingListRes.error ||
    servicesRes.error ||
    hoursRes.error
  ) {
    return apiPrivateError(
      "INTERNAL_ERROR",
      "Unable to load business dashboard overview.",
      500,
    );
  }

  return apiPrivateSuccess({
    business,
    membership,
    category: categoryRes.data ?? null,
    stats: {
      totalAppointments: totalRes.count ?? 0,
      upcomingAppointments: upcomingRes.count ?? 0,
      completedAppointments: completedRes.count ?? 0,
      cancelledAppointments: cancelledRes.count ?? 0,
      activeServices: servicesRes.count ?? 0,
    },
    upcomingAppointments: upcomingListRes.data ?? [],
    hours: hoursRes.data ?? [],
  });
}
