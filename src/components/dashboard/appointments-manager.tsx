"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CalendarClock,
  CalendarDays,
  CalendarX2,
  ChevronLeft,
  ChevronRight,
  Eye,
  Loader2,
  Lock,
  Search,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import {
  getAppointmentStatusBadge,
  isPendingPaymentStatus,
  type UIAppointmentStatus,
} from "@/lib/constants/business";
import {
  getLocalIsoDate,
  type AvailabilitySlot,
} from "@/lib/domain/availability";
import type { AppointmentStatus } from "@/types/database";

export interface DashboardAppointmentRow {
  id: string;
  service_id?: string;
  staff_id?: string;
  booking_code: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  service_name_snapshot: string;
  price_snapshot: number;
  currency_snapshot: string;
  start_at: string;
  end_at: string;
  status: UIAppointmentStatus;
  notes?: string | null;
  cancellation_reason?: string | null;
  checked_in_at?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  cancelled_at?: string | null;
  created_at?: string;
}

interface PaginationMeta {
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
}

interface AppointmentsManagerProps {
  businessId: string;
  timezone: string;
  isVerified: boolean;
  initialAppointments: DashboardAppointmentRow[];
  initialPagination?: PaginationMeta;
  initialStats: {
    totalAppointments: number;
    upcomingAppointments: number;
    pendingAppointments: number;
    completedAppointments: number;
    cancelledAppointments: number;
  };
}

type FilterTab =
  | "all"
  | "upcoming"
  | "pending"
  | "confirmed"
  | "completed"
  | "cancelled"
  | "no_show";

function formatDateTime(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function AppointmentsManager({
  businessId,
  timezone,
  isVerified,
  initialAppointments,
  initialPagination,
  initialStats,
}: AppointmentsManagerProps) {
  const router = useRouter();
  const { toast } = useToast();
  const [filter, setFilter] = useState<FilterTab>("all");
  const [dateFilter, setDateFilter] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [appointments, setAppointments] =
    useState<DashboardAppointmentRow[]>(initialAppointments);
  const [pagination, setPagination] = useState<PaginationMeta>(
    initialPagination ?? {
      page: 1,
      pageSize: 25,
      totalCount: initialAppointments.length,
      totalPages: 1,
    },
  );
  const [stats, setStats] = useState(initialStats);
  const [loadingFilter, setLoadingFilter] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedAppointment, setSelectedAppointment] =
    useState<DashboardAppointmentRow | null>(null);
  const [rescheduleTarget, setRescheduleTarget] =
    useState<DashboardAppointmentRow | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState<string>("");
  const [rescheduleSlots, setRescheduleSlots] = useState<AvailabilitySlot[]>([]);
  const [loadingRescheduleSlots, setLoadingRescheduleSlots] = useState(false);
  const [selectedNewSlot, setSelectedNewSlot] = useState<AvailabilitySlot | null>(null);
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);
  const [rescheduling, setRescheduling] = useState(false);
  const appointmentsAbortRef = useRef<AbortController | null>(null);
  const appointmentsReqIdRef = useRef(0);
  const rescheduleAbortRef = useRef<AbortController | null>(null);
  const rescheduleReqIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      appointmentsAbortRef.current?.abort();
      rescheduleAbortRef.current?.abort();
    };
  }, []);

  async function loadAppointments(
    nextFilter: FilterTab,
    nextDate: string,
    nextPage: number = 1,
  ) {
    appointmentsAbortRef.current?.abort();
    const controller = new AbortController();
    appointmentsAbortRef.current = controller;
    const reqId = ++appointmentsReqIdRef.current;

    setFilter(nextFilter);
    setDateFilter(nextDate);
    setErrorMsg(null);
    setLoadingFilter(true);

    try {
      const params = new URLSearchParams({
        filter: nextFilter,
        page: String(nextPage),
        pageSize: String(pagination.pageSize),
      });
      if (nextDate) {
        params.set("date", nextDate);
      }

      const response = await fetch(
        `/api/v1/businesses/${businessId}/appointments?${params.toString()}`,
        { signal: controller.signal },
      );
      const json = await response.json().catch(() => null);
      if (!mountedRef.current || reqId !== appointmentsReqIdRef.current) return;
      if (!response.ok) {
        setErrorMsg(json?.error?.message ?? "Unable to load appointments.");
        return;
      }
      setAppointments(json.data.appointments ?? []);
      if (json.data.stats) {
        setStats(json.data.stats);
      }
      if (json.data.pagination) {
        setPagination(json.data.pagination);
      }
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      if (mountedRef.current && reqId === appointmentsReqIdRef.current) {
        setErrorMsg("Network error while loading appointments.");
      }
    } finally {
      if (mountedRef.current && reqId === appointmentsReqIdRef.current) {
        setLoadingFilter(false);
      }
    }
  }

  async function loadRescheduleAvailability(
    serviceId: string,
    targetDate: string,
  ) {
    rescheduleAbortRef.current?.abort();
    const controller = new AbortController();
    rescheduleAbortRef.current = controller;
    const reqId = ++rescheduleReqIdRef.current;

    setLoadingRescheduleSlots(true);
    setRescheduleError(null);
    setSelectedNewSlot(null);
    try {
      const params = new URLSearchParams({
        serviceId,
        date: targetDate,
      });
      const res = await fetch(
        `/api/v1/businesses/${businessId}/availability?${params.toString()}`,
        { signal: controller.signal },
      );
      const json = await res.json().catch(() => null);
      if (!mountedRef.current || reqId !== rescheduleReqIdRef.current) return;
      if (!res.ok) {
        setRescheduleSlots([]);
        setRescheduleError(
          json?.error?.message ?? "Unable to load available time slots.",
        );
        return;
      }
      setRescheduleSlots(json?.data?.slots ?? []);
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      if (mountedRef.current && reqId === rescheduleReqIdRef.current) {
        setRescheduleSlots([]);
        setRescheduleError("Network error while checking available slots.");
      }
    } finally {
      if (mountedRef.current && reqId === rescheduleReqIdRef.current) {
        setLoadingRescheduleSlots(false);
      }
    }
  }

  function openRescheduleDialog(apt: DashboardAppointmentRow) {
    const initialIsoDate = getLocalIsoDate(timezone, new Date(apt.start_at));
    setRescheduleTarget(apt);
    setRescheduleDate(initialIsoDate);
    setRescheduleSlots([]);
    setSelectedNewSlot(null);
    setRescheduleError(null);
    if (apt.service_id) {
      void loadRescheduleAvailability(apt.service_id, initialIsoDate);
    } else {
      setRescheduleError("Service identifier unavailable for this appointment.");
    }
  }

  async function handleConfirmReschedule() {
    if (!rescheduleTarget || !selectedNewSlot || !isVerified) return;
    setRescheduling(true);
    setRescheduleError(null);
    try {
      const res = await fetch(
        `/api/v1/businesses/${businessId}/appointments/${rescheduleTarget.id}/reschedule`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            startAt: selectedNewSlot.startAt,
            ...(rescheduleTarget.staff_id ? { staffId: rescheduleTarget.staff_id } : {}),
          }),
        },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = json?.error?.message ?? "Unable to reschedule appointment.";
        setRescheduleError(msg);
        toast({ title: "Reschedule failed", description: msg, variant: "error" });
        return;
      }
      toast({
        title: "Appointment rescheduled",
        description: `Moved ${rescheduleTarget.booking_code} to the new time slot.`,
        variant: "success",
      });
      setRescheduleTarget(null);
      await loadAppointments(filter, dateFilter, pagination.page);
      router.refresh();
    } catch {
      setRescheduleError("Network error while rescheduling.");
    } finally {
      setRescheduling(false);
    }
  }

  async function handleStatusChange(
    appointmentId: string,
    status: AppointmentStatus,
    cancellationReason?: string,
  ) {
    if (!isVerified) return;
    setErrorMsg(null);
    setUpdatingId(appointmentId);

    try {
      const response = await fetch(
        `/api/v1/businesses/${businessId}/appointments/${appointmentId}/status`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status,
            ...(cancellationReason ? { cancellationReason } : {}),
          }),
        },
      );
      const json = await response.json().catch(() => null);
      if (!response.ok) {
        const msg =
          json?.error?.message ?? "Unable to update appointment status.";
        setErrorMsg(msg);
        toast({
          title: "Update failed",
          description: msg,
          variant: "error",
        });
        return;
      }
      if (selectedAppointment?.id === appointmentId && json.data?.appointment) {
        setSelectedAppointment(json.data.appointment);
      }
      toast({
        title: "Appointment updated",
        description: `Status changed to ${getAppointmentStatusBadge(status).label}.`,
        variant: "success",
      });
      await loadAppointments(filter, dateFilter, pagination.page);
      router.refresh();
    } catch {
      const msg = "Network error while updating appointment.";
      setErrorMsg(msg);
      toast({
        title: "Network error",
        description: msg,
        variant: "error",
      });
    } finally {
      setUpdatingId(null);
    }
  }

  const filteredAppointments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return appointments;
    return appointments.filter(
      (apt) =>
        apt.booking_code.toLowerCase().includes(q) ||
        apt.customer_name.toLowerCase().includes(q) ||
        apt.customer_email.toLowerCase().includes(q) ||
        apt.service_name_snapshot.toLowerCase().includes(q),
    );
  }, [appointments, searchQuery]);

  function renderActionButtons(apt: DashboardAppointmentRow) {
    const busy = updatingId === apt.id;
    const isAwaitingPayment = isPendingPaymentStatus(apt.status);
    return (
      <>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setSelectedAppointment(apt)}
        >
          <Eye className="mr-1 h-3.5 w-3.5" />
          Details
        </Button>

        {!isAwaitingPayment &&
          (apt.status === "pending" || apt.status === "confirmed") && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!isVerified || busy}
              onClick={() => openRescheduleDialog(apt)}
            >
              <CalendarClock className="mr-1 h-3.5 w-3.5" />
              Reschedule
            </Button>
          )}

        {!isAwaitingPayment && apt.status === "pending" && (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!isVerified || busy}
              onClick={() => handleStatusChange(apt.id, "confirmed")}
            >
              Accept
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!isVerified || busy}
              onClick={() =>
                handleStatusChange(apt.id, "cancelled", "Declined by business")
              }
            >
              Reject
            </Button>
          </>
        )}

        {apt.status === "confirmed" && (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!isVerified || busy}
              onClick={() => handleStatusChange(apt.id, "checked_in")}
            >
              Check In
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!isVerified || busy}
              onClick={() => handleStatusChange(apt.id, "completed")}
            >
              Complete
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!isVerified || busy}
              onClick={() =>
                handleStatusChange(apt.id, "cancelled", "Cancelled by business")
              }
            >
              Cancel
            </Button>
          </>
        )}

        {apt.status === "checked_in" && (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!isVerified || busy}
              onClick={() => handleStatusChange(apt.id, "in_progress")}
            >
              Start
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!isVerified || busy}
              onClick={() => handleStatusChange(apt.id, "completed")}
            >
              Complete
            </Button>
          </>
        )}

        {apt.status === "in_progress" && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!isVerified || busy}
            onClick={() => handleStatusChange(apt.id, "completed")}
          >
            Complete
          </Button>
        )}
      </>
    );
  }

  const tabs: Array<{ key: FilterTab; label: string; count?: number }> = [
    { key: "all", label: "All", count: stats.totalAppointments },
    { key: "upcoming", label: "Upcoming", count: stats.upcomingAppointments },
    { key: "pending", label: "Pending Requests", count: stats.pendingAppointments },
    { key: "confirmed", label: "Confirmed" },
    { key: "completed", label: "Completed", count: stats.completedAppointments },
    { key: "cancelled", label: "Cancelled", count: stats.cancelledAppointments },
    { key: "no_show", label: "No Show" },
  ];

  return (
    <>
      <Card className="border-border bg-card">
        <CardHeader className="space-y-4">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div>
              <CardTitle className="flex items-center gap-2 text-lg font-semibold">
                <CalendarDays className="h-4 w-4 text-primary" />
                Appointments &amp; Booking Requests
              </CardTitle>
              <CardDescription>
                Filter by date or status and manage booking requests in{" "}
                {timezone}.
              </CardDescription>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground"
                />
                <Input
                  id="apt-search-filter"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search code, customer, service..."
                  aria-label="Search appointments"
                  className="h-8 w-56 pl-8 text-xs"
                />
              </div>

              <label
                htmlFor="apt-date-filter"
                className="text-xs text-muted-foreground"
              >
                Date:
              </label>
              <Input
                id="apt-date-filter"
                type="date"
                value={dateFilter}
                onChange={(e) => loadAppointments(filter, e.target.value)}
                className="h-8 w-40 text-xs"
              />
              {dateFilter && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="Clear date filter"
                  onClick={() => loadAppointments(filter, "")}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {tabs.map((t) => (
              <Button
                key={t.key}
                type="button"
                size="sm"
                variant={filter === t.key ? "default" : "outline"}
                className="tabular-nums"
                onClick={() => loadAppointments(t.key, dateFilter)}
              >
                {t.label}
                {typeof t.count === "number" ? ` (${t.count})` : ""}
              </Button>
            ))}
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {!isVerified && (
            <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
              <Lock className="h-3.5 w-3.5 shrink-0" />
              <span>
                Appointment status management is reserved for verified active
                businesses.
              </span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {errorMsg}
            </div>
          )}

          {loadingFilter ? (
            <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Loading appointments...
            </div>
          ) : filteredAppointments.length === 0 ? (
            <EmptyState
              icon={CalendarX2}
              title="No appointments found"
              description={
                searchQuery.trim()
                  ? "No bookings match your search query and active filters."
                  : isVerified
                    ? "No bookings match the selected date or status filter."
                    : "Your business will start receiving appointments once approved and services are published."
              }
              action={
                searchQuery.trim() || dateFilter || filter !== "all" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSearchQuery("");
                      loadAppointments("all", "");
                    }}
                  >
                    Reset filters
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <>
              <div className="space-y-3 md:hidden">
                {filteredAppointments.map((apt) => {
                  const badge = getAppointmentStatusBadge(apt.status);
                  return (
                    <div
                      key={apt.id}
                      className="rounded-lg border border-border bg-card p-3.5 shadow-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-mono text-xs text-muted-foreground">
                            {apt.booking_code}
                          </span>
                          <p className="truncate text-sm font-semibold text-foreground">
                            {apt.customer_name}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">
                            {apt.customer_email}
                          </p>
                        </div>
                        <Badge variant="outline" className={badge.className}>
                          {badge.label}
                        </Badge>
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs">
                        <span className="font-medium text-foreground">
                          {apt.service_name_snapshot}
                        </span>
                        <span className="tabular-nums text-muted-foreground">
                          {formatDateTime(apt.start_at, timezone)}
                        </span>
                      </div>

                      <div className="mt-3 flex flex-wrap gap-1.5">
                        {renderActionButtons(apt)}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="hidden overflow-x-auto md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Code</TableHead>
                      <TableHead>Customer</TableHead>
                      <TableHead>Service</TableHead>
                      <TableHead>Scheduled</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredAppointments.map((apt) => {
                      const badge = getAppointmentStatusBadge(apt.status);
                      return (
                        <TableRow key={apt.id}>
                          <TableCell className="font-mono text-xs">
                            {apt.booking_code}
                          </TableCell>
                          <TableCell>
                            <p className="text-sm font-medium text-foreground">
                              {apt.customer_name}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {apt.customer_email}
                            </p>
                          </TableCell>
                          <TableCell className="text-sm">
                            {apt.service_name_snapshot}
                          </TableCell>
                          <TableCell className="tabular-nums text-xs text-muted-foreground">
                            {formatDateTime(apt.start_at, timezone)}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className={badge.className}>
                              {badge.label}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="inline-flex flex-wrap justify-end gap-1.5">
                              {renderActionButtons(apt)}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              {pagination.totalPages > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
                  <span className="tabular-nums">
                    Page {pagination.page} of {pagination.totalPages} ({pagination.totalCount} total)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={loadingFilter || pagination.page <= 1}
                      onClick={() =>
                        loadAppointments(filter, dateFilter, pagination.page - 1)
                      }
                    >
                      <ChevronLeft className="mr-1 h-3.5 w-3.5" />
                      Previous
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={
                        loadingFilter || pagination.page >= pagination.totalPages
                      }
                      onClick={() =>
                        loadAppointments(filter, dateFilter, pagination.page + 1)
                      }
                    >
                      Next
                      <ChevronRight className="ml-1 h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={Boolean(selectedAppointment)}
        onOpenChange={(open) => {
          if (!open) setSelectedAppointment(null);
        }}
      >
        <DialogContent className="max-w-lg">
          {selectedAppointment && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  Booking{" "}
                  <span className="font-mono">
                    {selectedAppointment.booking_code}
                  </span>
                </DialogTitle>
                <DialogDescription>
                  Full customer reservation and lifecycle details.
                </DialogDescription>
              </DialogHeader>

              {isPendingPaymentStatus(selectedAppointment.status) && (
                <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-300">
                  Awaiting online payment. Manual status changes are disabled
                  until payment completes or the hold expires.
                </div>
              )}

              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-muted-foreground">Status</dt>
                  <dd className="mt-0.5">
                    {(() => {
                      const selectedBadge = getAppointmentStatusBadge(
                        selectedAppointment.status,
                      );
                      return (
                        <Badge variant="outline" className={selectedBadge.className}>
                          {selectedBadge.label}
                        </Badge>
                      );
                    })()}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Service</dt>
                  <dd className="font-medium text-foreground">
                    {selectedAppointment.service_name_snapshot}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Customer</dt>
                  <dd className="text-foreground">
                    {selectedAppointment.customer_name}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Email</dt>
                  <dd className="text-foreground">
                    {selectedAppointment.customer_email}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Phone</dt>
                  <dd className="text-foreground">
                    {selectedAppointment.customer_phone ?? "Not provided"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Price</dt>
                  <dd className="text-foreground">
                    {Number(selectedAppointment.price_snapshot).toFixed(2)}{" "}
                    {selectedAppointment.currency_snapshot}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-xs text-muted-foreground">
                    Scheduled Time ({timezone})
                  </dt>
                  <dd className="text-foreground">
                    {formatDateTime(selectedAppointment.start_at, timezone)} —{" "}
                    {formatDateTime(selectedAppointment.end_at, timezone)}
                  </dd>
                </div>
                {selectedAppointment.notes && (
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-muted-foreground">
                      Customer Notes
                    </dt>
                    <dd className="text-foreground">
                      {selectedAppointment.notes}
                    </dd>
                  </div>
                )}
                {selectedAppointment.cancellation_reason && (
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-muted-foreground">
                      Cancellation / Rejection Reason
                    </dt>
                    <dd className="text-destructive">
                      {selectedAppointment.cancellation_reason}
                    </dd>
                  </div>
                )}
              </dl>

              <DialogFooter className="flex flex-wrap gap-2">
                {isVerified &&
                  (selectedAppointment.status === "pending" ||
                    selectedAppointment.status === "confirmed") && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={updatingId === selectedAppointment.id}
                      onClick={() =>
                        handleStatusChange(selectedAppointment.id, "no_show")
                      }
                    >
                      Mark No Show
                    </Button>
                  )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setSelectedAppointment(null)}
                >
                  Close
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(rescheduleTarget)}
        onOpenChange={(open) => {
          if (!open) setRescheduleTarget(null);
        }}
      >
        <DialogContent className="max-w-md">
          {rescheduleTarget && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  Reschedule{" "}
                  <span className="font-mono">
                    {rescheduleTarget.booking_code}
                  </span>
                </DialogTitle>
                <DialogDescription>
                  Select an open time slot for {rescheduleTarget.customer_name} (
                  {rescheduleTarget.service_name_snapshot}) in {timezone}.
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-4">
                {rescheduleError && (
                  <div
                    role="alert"
                    className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    {rescheduleError}
                  </div>
                )}

                <div className="space-y-1.5">
                  <label
                    htmlFor="reschedule-date"
                    className="text-xs font-medium text-foreground"
                  >
                    Target Date
                  </label>
                  <Input
                    id="reschedule-date"
                    type="date"
                    value={rescheduleDate}
                    onChange={(e) => {
                      const nextDate = e.target.value;
                      setRescheduleDate(nextDate);
                      if (rescheduleTarget.service_id && nextDate) {
                        void loadRescheduleAvailability(
                          rescheduleTarget.service_id,
                          nextDate,
                        );
                      }
                    }}
                  />
                </div>

                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-foreground">
                    Available Slots
                  </p>
                  {loadingRescheduleSlots ? (
                    <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Loading available slots...
                    </div>
                  ) : rescheduleSlots.length === 0 ? (
                    <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                      No open slots available on this date.
                    </p>
                  ) : (
                    <div className="grid max-h-48 grid-cols-3 gap-2 overflow-y-auto">
                      {rescheduleSlots.map((slot) => {
                        const selected =
                          selectedNewSlot?.startAt === slot.startAt;
                        return (
                          <button
                            key={slot.startAt}
                            type="button"
                            onClick={() => setSelectedNewSlot(slot)}
                            aria-pressed={selected}
                            className={`rounded-md border px-2 py-1.5 text-xs font-medium tabular-nums transition-colors ${
                              selected
                                ? "border-primary bg-primary text-primary-foreground"
                                : "border-border bg-background hover:bg-accent"
                            }`}
                          >
                            {slot.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setRescheduleTarget(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={!selectedNewSlot || rescheduling}
                  onClick={handleConfirmReschedule}
                >
                  {rescheduling ? (
                    <>
                      <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      Saving...
                    </>
                  ) : (
                    "Confirm Reschedule"
                  )}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
