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

export type PaymentOrderLifecycleStatus =
  | "creating_order"
  | "created"
  | "captured"
  | "failed"
  | "expired"
  | "amount_mismatch"
  | "late_payment_refund_required"
  | "cancelled";

export type PaymentRefundLifecycleStatus =
  | "none"
  | "refund_required"
  | "refund_requested"
  | "refund_pending"
  | "refund_partially_processed"
  | "refund_processed"
  | "refund_failed";

export const PAYMENT_ORDER_STATUS_BADGE: Record<
  PaymentOrderLifecycleStatus,
  { label: string; className: string }
> = {
  creating_order: {
    label: "Initializing",
    className: "bg-slate-100 text-slate-700 border-slate-200",
  },
  created: {
    label: "Awaiting Checkout",
    className: "bg-amber-50 text-amber-800 border-amber-200",
  },
  captured: {
    label: "Paid",
    className: "bg-emerald-50 text-emerald-700 border-emerald-200",
  },
  failed: {
    label: "Payment Failed",
    className: "bg-red-50 text-red-700 border-red-200",
  },
  expired: {
    label: "Expired",
    className: "bg-muted text-muted-foreground border-border",
  },
  amount_mismatch: {
    label: "Amount Mismatch",
    className: "bg-red-50 text-red-800 border-red-300",
  },
  late_payment_refund_required: {
    label: "Late Capture (Refund)",
    className: "bg-amber-50 text-amber-900 border-amber-300",
  },
  cancelled: {
    label: "Cancelled",
    className: "bg-muted text-muted-foreground border-border",
  },
};

export const PAYMENT_REFUND_STATUS_BADGE: Record<
  PaymentRefundLifecycleStatus,
  { label: string; className: string }
> = {
  none: {
    label: "Not Refunded",
    className: "bg-muted text-muted-foreground border-border",
  },
  refund_required: {
    label: "Refund Required",
    className: "bg-amber-50 text-amber-900 border-amber-300",
  },
  refund_requested: {
    label: "Refund Requested",
    className: "bg-sky-50 text-sky-700 border-sky-200",
  },
  refund_pending: {
    label: "Refund Pending",
    className: "bg-sky-50 text-sky-700 border-sky-200",
  },
  refund_partially_processed: {
    label: "Partially Refunded",
    className: "bg-indigo-50 text-indigo-700 border-indigo-200",
  },
  refund_processed: {
    label: "Refunded",
    className: "bg-emerald-50 text-emerald-700 border-emerald-200",
  },
  refund_failed: {
    label: "Refund Failed",
    className: "bg-red-50 text-red-700 border-red-200",
  },
};

export function getPaymentOrderStatusBadge(status: string): {
  label: string;
  className: string;
} {
  if (Object.prototype.hasOwnProperty.call(PAYMENT_ORDER_STATUS_BADGE, status)) {
    return PAYMENT_ORDER_STATUS_BADGE[status as PaymentOrderLifecycleStatus];
  }
  return {
    label: status.replace(/_/g, " "),
    className: "bg-muted text-muted-foreground border-border",
  };
}

export function getPaymentRefundStatusBadge(status: string): {
  label: string;
  className: string;
} {
  if (Object.prototype.hasOwnProperty.call(PAYMENT_REFUND_STATUS_BADGE, status)) {
    return PAYMENT_REFUND_STATUS_BADGE[status as PaymentRefundLifecycleStatus];
  }
  return {
    label: status.replace(/_/g, " "),
    className: "bg-muted text-muted-foreground border-border",
  };
}
