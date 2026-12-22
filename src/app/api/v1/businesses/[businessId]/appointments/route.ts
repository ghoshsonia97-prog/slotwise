import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import {
  isVisibleDashboardAppointment,
  VISIBLE_APPOINTMENT_STATUSES,
} from "@/lib/bookings/visibility";
import { UPCOMING_APPOINTMENT_STATUSES } from "@/lib/constants/business";
import { getLocalDayUtcBounds } from "@/lib/domain/availability";
import { isoDateSchema } from "@/schemas/common";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { businessId } = await context.params;
  const { supabase, business, errorResponse } =
    await requireApiBusinessAccess(businessId);
  if (errorResponse || !supabase || !business) {
    return errorResponse!;
  }

  const filter = request.nextUrl.searchParams.get("filter") ?? "all";
  const dateParam = request.nextUrl.searchParams.get("date");

  if (dateParam) {
    const validDate = isoDateSchema.safeParse(dateParam);
    if (!validDate.success) {
      return apiError("BAD_REQUEST", "Date filter must use YYYY-MM-DD format.", 400);
    }
  }

  const nowIso = new Date().toISOString();

  let listQuery = supabase
    .from("appointments")
    .select(
      "id, booking_code, customer_name, customer_email, customer_phone, service_name_snapshot, price_snapshot, currency_snapshot, start_at, end_at, status, notes, cancellation_reason, checked_in_at, started_at, completed_at, cancelled_at, created_at",
    )
    .eq("business_id", business.id);

  if (dateParam) {
    const { startIso, endIso } = getLocalDayUtcBounds(
      dateParam,
      business.timezone,
    );
    listQuery = listQuery.gte("start_at", startIso).lt("start_at", endIso);
  }

  if (filter === "upcoming") {
    listQuery = listQuery
      .in("status", [...UPCOMING_APPOINTMENT_STATUSES])
      .gte("start_at", nowIso)
      .order("start_at", { ascending: true });
  } else if (filter === "pending") {
    listQuery = listQuery
      .eq("status", "pending")
      .order("start_at", { ascending: true });
  } else if (filter === "confirmed") {
    listQuery = listQuery
      .eq("status", "confirmed")
      .order("start_at", { ascending: true });
  } else if (filter === "completed") {
    listQuery = listQuery
      .eq("status", "completed")
      .order("start_at", { ascending: false });
  } else if (filter === "cancelled") {
    listQuery = listQuery
      .eq("status", "cancelled")
      .order("start_at", { ascending: false });
  } else if (filter === "no_show") {
    listQuery = listQuery
      .eq("status", "no_show")
      .order("start_at", { ascending: false });
  } else {
    listQuery = listQuery
      .in("status", [...VISIBLE_APPOINTMENT_STATUSES])
      .order("start_at", { ascending: false });
  }

  const [
    listRes,
    totalRes,
    upcomingRes,
    pendingRes,
    completedRes,
    cancelledRes,
  ] = await Promise.all([
    listQuery.limit(100),
    supabase
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("business_id", business.id)
      .in("status", [...VISIBLE_APPOINTMENT_STATUSES]),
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
      .eq("status", "pending"),
    supabase
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("business_id", business.id)
      .eq("status", "completed"),
    supabase
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("business_id", business.id)
      .eq("status", "cancelled"),
  ]);

  if (
    listRes.error ||
    totalRes.error ||
    upcomingRes.error ||
    pendingRes.error ||
    completedRes.error ||
    cancelledRes.error
  ) {
    return apiError("INTERNAL_ERROR", "Unable to load appointments.", 500);
  }

  return apiSuccess({
    appointments: (listRes.data ?? []).filter((apt) =>
      isVisibleDashboardAppointment(apt),
    ),
    stats: {
      totalAppointments: totalRes.count ?? 0,
      upcomingAppointments: upcomingRes.count ?? 0,
      pendingAppointments: pendingRes.count ?? 0,
      completedAppointments: completedRes.count ?? 0,
      cancelledAppointments: cancelledRes.count ?? 0,
    },
  });
}
