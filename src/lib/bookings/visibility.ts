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
