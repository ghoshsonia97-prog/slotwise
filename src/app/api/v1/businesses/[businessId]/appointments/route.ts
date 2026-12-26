import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import {
  EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER,
  VISIBLE_APPOINTMENT_STATUSES,
  countWithPaymentFilterFallback,
  isVisibleDashboardAppointment,
  runWithPaymentColumnsFallback,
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
  const rawPage = Number(request.nextUrl.searchParams.get("page") ?? "1");
  const rawPageSize = Number(request.nextUrl.searchParams.get("pageSize") ?? "25");
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  const pageSize =
    Number.isInteger(rawPageSize) && rawPageSize >= 1 && rawPageSize <= 100
      ? rawPageSize
      : 25;
  const fromIndex = (page - 1) * pageSize;
  const toIndex = fromIndex + pageSize - 1;

  if (dateParam) {
    const validDate = isoDateSchema.safeParse(dateParam);
    if (!validDate.success) {
      return apiPrivateError("BAD_REQUEST", "Date filter must use YYYY-MM-DD format.", 400);
    }
  }

  const nowIso = new Date().toISOString();

  const applyFiltersAndSort = <T extends {
    gte: (col: string, val: string) => T;
    lt: (col: string, val: string) => T;
    eq: (col: string, val: string) => T;
    in: (col: string, vals: readonly string[]) => T;
    order: (col: string, opts: { ascending: boolean }) => T;
    range: (from: number, to: number) => T;
  }>(
    initialQuery: T,
  ) => {
    let query = initialQuery;

    if (dateParam) {
      const { startIso, endIso } = getLocalDayUtcBounds(
        dateParam,
        business.timezone,
      );
      query = query.gte("start_at", startIso).lt("start_at", endIso);
    }

    if (filter === "upcoming") {
      return query
        .in("status", [...UPCOMING_APPOINTMENT_STATUSES])
        .gte("start_at", nowIso)
        .order("start_at", { ascending: true })
        .range(fromIndex, toIndex);
    }
    if (filter === "pending") {
      return query
        .eq("status", "pending")
        .order("start_at", { ascending: true })
        .range(fromIndex, toIndex);
    }
    if (filter === "confirmed") {
      return query
        .eq("status", "confirmed")
        .order("start_at", { ascending: true })
        .range(fromIndex, toIndex);
    }
    if (filter === "completed") {
      return query
        .eq("status", "completed")
        .order("start_at", { ascending: false })
        .range(fromIndex, toIndex);
    }
    if (filter === "cancelled") {
      return query
        .eq("status", "cancelled")
        .order("start_at", { ascending: false })
        .range(fromIndex, toIndex);
    }
    if (filter === "no_show") {
      return query
        .eq("status", "no_show")
        .order("start_at", { ascending: false })
        .range(fromIndex, toIndex);
    }

    return query
      .in("status", [...VISIBLE_APPOINTMENT_STATUSES])
      .order("start_at", { ascending: false })
      .range(fromIndex, toIndex);
  };

  const [
    listRes,
    totalRes,
    upcomingRes,
    pendingRes,
    completedRes,
    cancelledRes,
  ] = await Promise.all([
    runWithPaymentColumnsFallback(
      () =>
        applyFiltersAndSort(
          supabase
            .from("appointments")
            .select(
              "id, service_id, staff_id, booking_code, customer_name, customer_email, customer_phone, service_name_snapshot, price_snapshot, currency_snapshot, start_at, end_at, status, notes, cancellation_reason, checked_in_at, started_at, completed_at, cancelled_at, created_at, checkin_token, payment_required" as "*",
              { count: "exact" },
            )
            .eq("business_id", business.id)
            .or(EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER),
        ),
      () =>
        applyFiltersAndSort(
          supabase
            .from("appointments")
            .select(
              "id, service_id, staff_id, booking_code, customer_name, customer_email, customer_phone, service_name_snapshot, price_snapshot, currency_snapshot, start_at, end_at, status, notes, cancellation_reason, checked_in_at, started_at, completed_at, cancelled_at, created_at",
              { count: "exact" },
            )
            .eq("business_id", business.id),
        ),
    ),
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
      .eq("status", "pending"),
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
  ]);

  if (
    listRes.error ||
    totalRes.error ||
    upcomingRes.error ||
    pendingRes.error ||
    completedRes.error ||
    cancelledRes.error
  ) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to load appointments.", 500);
  }

  const listCount =
    typeof listRes.count === "number"
      ? listRes.count
      : (listRes.data ?? []).length;

  return apiPrivateSuccess({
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
    pagination: {
      page,
      pageSize,
      totalCount: listCount,
      totalPages: Math.max(1, Math.ceil(listCount / pageSize)),
    },
  });
}
