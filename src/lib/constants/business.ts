import type { AppointmentStatus, BusinessStatus, ServiceMode } from "@/types/database";

export const BUSINESS_STATUS_BADGE: Record<
  BusinessStatus,
  { label: string; className: string; description: string }
> = {
  pending_verification: {
    label: "Pending Verification",
    className:
      "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900",
    description:
      "Your registration is awaiting platform administrator verification. Public storefront and verified operations unlock once approved.",
  },
  active: {
    label: "Verified & Active",
    className:
      "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900",
    description:
      "Your business is verified and live. Customers can view your storefront and book services according to your schedule.",
  },
  suspended: {
    label: "Suspended",
    className:
      "bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900",
    description:
      "This business is currently suspended by a platform administrator. Verified operations are paused.",
  },
  archived: {
    label: "Archived",
    className:
      "bg-muted text-muted-foreground border-border",
    description:
      "This business has been archived and is no longer visible to customers.",
  },
};

export type UIAppointmentStatus = AppointmentStatus | "pending_payment";

export const APPOINTMENT_STATUS_BADGE: Record<
  UIAppointmentStatus,
  { label: string; className: string }
> = {
  pending_payment: {
    label: "Awaiting Payment",
    className:
      "bg-slate-100 text-slate-800 border-slate-300 dark:bg-slate-900/60 dark:text-slate-300 dark:border-slate-700",
  },
  pending: {
    label: "Pending Request",
    className:
      "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900",
  },
  confirmed: {
    label: "Confirmed",
    className:
      "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-900",
  },
  checked_in: {
    label: "Checked In",
    className:
      "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900",
  },
  in_progress: {
    label: "In Progress",
    className:
      "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-900",
  },
  completed: {
    label: "Completed",
    className:
      "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900",
  },
  cancelled: {
    label: "Cancelled",
    className:
      "bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900",
  },
  no_show: {
    label: "No Show",
    className: "bg-muted text-muted-foreground border-border",
  },
};

export function getAppointmentStatusBadge(status: string): {
  label: string;
  className: string;
} {
  if (Object.prototype.hasOwnProperty.call(APPOINTMENT_STATUS_BADGE, status)) {
    return APPOINTMENT_STATUS_BADGE[status as UIAppointmentStatus];
  }
  return {
    label: status.replace(/_/g, " "),
    className: "bg-muted text-muted-foreground border-border",
  };
}

export function isPendingPaymentStatus(
  status: string | null | undefined,
): boolean {
  return status === "pending_payment";
}

/**
 * Valid status transitions for server-side manual status updates.
 * Paid/unpaid terminal states and pending_payment holds cannot transition manually.
 */
export const ALLOWED_APPOINTMENT_STATUS_TRANSITIONS: Record<
  UIAppointmentStatus,
  readonly AppointmentStatus[]
> = {
  pending_payment: [],
  pending: ["confirmed", "cancelled", "no_show"],
  confirmed: ["checked_in", "completed", "cancelled", "no_show"],
  checked_in: ["in_progress", "completed", "cancelled"],
  in_progress: ["completed", "cancelled"],
  completed: [],
  cancelled: [],
  no_show: [],
};

export function canTransitionAppointmentStatus(
  fromStatus: string,
  toStatus: AppointmentStatus,
): boolean {
  if (
    !Object.prototype.hasOwnProperty.call(
      ALLOWED_APPOINTMENT_STATUS_TRANSITIONS,
      fromStatus,
    )
  ) {
    return false;
  }
  return ALLOWED_APPOINTMENT_STATUS_TRANSITIONS[
    fromStatus as UIAppointmentStatus
  ].includes(toStatus);
}

export const SERVICE_MODE_LABELS: Record<ServiceMode, string> = {
  appointment_only: "Appointments only",
  queue_only: "Walk-in queue only",
  both: "Appointments & walk-in queue",
};

export const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export const UPCOMING_APPOINTMENT_STATUSES: readonly AppointmentStatus[] = [
  "pending",
  "confirmed",
  "checked_in",
  "in_progress",
];
