import { isPendingPaymentStatus } from "@/lib/constants/business";
import type { AppointmentStatus } from "@/types/database";

/**
 * All appointment statuses that exist in both pre-payment (01-16) and
 * post-payment (12A/12B) schemas, intentionally excluding 'pending_payment'
 * holds so unconfirmed holds are omitted from dashboard stats and lists
 * without referencing 'pending_payment' as an enum literal before 12A applies.
 */
export const VISIBLE_APPOINTMENT_STATUSES: readonly AppointmentStatus[] = [
  "pending",
  "confirmed",
  "checked_in",
  "in_progress",
  "completed",
  "cancelled",
  "no_show",
];

/**
 * PostgREST `.or(...)` clause matching rows that are either non-payment
 * appointments (`payment_required = false`) or verified bookings that received
 * a check-in pass (`checkin_token IS NOT NULL`).
 * Excludes active `pending_payment` holds and expired/abandoned unpaid holds.
 */
export const EXCLUDED_UNPAID_APPOINTMENTS_OR_FILTER =
  "payment_required.eq.false,checkin_token.not.is.null";

/**
 * Determines whether an appointment row should block slot availability.
 * Confirmed/in-flight appointments always block; pending_payment holds block
 * strictly while payment_expires_at > now.
 */
export function isActiveSlotBlockingAppointment(
  apt: {
    status: string;
    payment_expires_at?: string | null;
  },
  nowMs: number = Date.now(),
): boolean {
  if (isPendingPaymentStatus(apt.status)) {
    if (!apt.payment_expires_at) {
      return false;
    }
    const expiresMs = new Date(apt.payment_expires_at).getTime();
    return Number.isFinite(expiresMs) && expiresMs > nowMs;
  }

  return (
    apt.status === "pending" ||
    apt.status === "confirmed" ||
    apt.status === "checked_in" ||
    apt.status === "in_progress"
  );
}

/**
 * Excludes active pending_payment holds and expired/abandoned unpaid holds
 * (payment_required = true with checkin_token = null) from operational views.
 */
export function isVisibleDashboardAppointment(apt: {
  status: string;
  payment_required?: boolean | null;
  checkin_token?: string | null;
}): boolean {
  if (isPendingPaymentStatus(apt.status)) {
    return false;
  }
  if (apt.payment_required === true && !apt.checkin_token) {
    return false;
  }
  return true;
}

/**
 * Excludes abandoned/expired unpaid holds from customer history while keeping
 * active `pending_payment` holds (shown in Awaiting Payment) and all free/paid bookings.
 */
export function isVisibleCustomerAppointment(apt: {
  status: string;
  payment_required?: boolean | null;
  checkin_token?: string | null;
}): boolean {
  if (isPendingPaymentStatus(apt.status)) {
    return true;
  }
  if (apt.payment_required === true && !apt.checkin_token) {
    return false;
  }
  return true;
}

interface SupabaseLikeResult<T> {
  data: T | null;
  count?: number | null;
  error: { code?: string; message?: string } | null;
}

interface SupabaseLikeCountResult {
  count: number | null;
  error: { code?: string; message?: string } | null;
}

/**
 * Executes a payment-aware query first (`payment_required` + `checkin_token`),
 * falling back cleanly when running against pre-12B databases (SQLSTATE 42703).
 */
export async function runWithPaymentColumnsFallback<T>(
  withPaymentColumns: () => PromiseLike<SupabaseLikeResult<T>>,
  withoutPaymentColumns: () => PromiseLike<SupabaseLikeResult<T>>,
): Promise<SupabaseLikeResult<T>> {
  const initial = await withPaymentColumns();
  if (initial.error?.code === "42703") {
    return withoutPaymentColumns();
  }
  return initial;
}

/**
 * Executes a payment-aware count query first (`payment_required.eq.false,checkin_token.not.is.null`),
 * falling back cleanly when `payment_required` is not yet present (SQLSTATE 42703).
 */
export async function countWithPaymentFilterFallback(
  withPaymentFilter: () => PromiseLike<SupabaseLikeCountResult>,
  withoutPaymentFilter: () => PromiseLike<SupabaseLikeCountResult>,
): Promise<SupabaseLikeCountResult> {
  const initial = await withPaymentFilter();
  if (initial.error?.code === "42703") {
    return withoutPaymentFilter();
  }
  return initial;
}
