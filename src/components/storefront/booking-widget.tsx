"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  Lock,
  UserCheck,
} from "lucide-react";
import { CopyCodeButton } from "@/components/storefront/copy-code-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import type { CategoryBookingConfig } from "@/lib/constants/categories";
import type { AvailabilitySlot } from "@/lib/domain/availability";
import {
  createBookingSchema,
  type CreateBookingFormValues,
  type CreateBookingInput,
} from "@/schemas/booking";
import type { ServiceMode, Tables } from "@/types/database";

interface PublicStaffOption {
  id: string;
  display_name: string;
  job_title: string | null;
}

interface BookingResult {
  id: string;
  bookingCode: string;
  checkinToken: string | null;
  status: string;
  serviceName: string;
  price: number;
  currency: string;
  startAt: string;
  endAt: string;
  timezone: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  notes: string | null;
  businessName: string;
  businessSlug: string;
}

interface BookingWidgetProps {
  business: {
    id: string;
    name: string;
    slug: string;
    timezone: string;
    max_booking_advance_days: number;
    require_account_for_booking: boolean;
    auto_confirm_bookings: boolean;
  };
  services: Array<
    Pick<
      Tables<"services">,
      "id" | "name" | "description" | "duration_minutes" | "price" | "currency" | "mode"
    >
  >;
  staff: PublicStaffOption[];
  categoryConfig: CategoryBookingConfig;
  selectedServiceId: string;
  onSelectServiceId: (serviceId: string) => void;
  minDate: string;
  maxDate: string;
  isSignedIn: boolean;
  defaultCustomer: {
    name: string;
    email: string;
    phone: string;
  };
}

function formatInZone(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      dateStyle: "full",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function BookingWidget({
  business,
  services,
  staff,
  categoryConfig,
  selectedServiceId,
  onSelectServiceId,
  minDate,
  maxDate,
  isSignedIn,
  defaultCustomer,
}: BookingWidgetProps) {
  const { toast } = useToast();
  const bookableServices = services.filter(
    (s) => s.mode === ("appointment_only" satisfies ServiceMode) || s.mode === "both",
  );

  const [selectedStaffId, setSelectedStaffId] = useState<string>("");
  const [selectedDate, setSelectedDate] = useState<string>(minDate);
  const [slots, setSlots] = useState<AvailabilitySlot[]>([]);
  const [isClosedDay, setIsClosedDay] = useState(false);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [slotsError, setSlotsError] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<AvailabilitySlot | null>(null);
  const [step, setStep] = useState<"schedule" | "details" | "review" | "confirmed">(
    "schedule",
  );
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<BookingResult | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const activeService =
    bookableServices.find((s) => s.id === selectedServiceId) ??
    bookableServices[0] ??
    null;

  const {
    register,
    handleSubmit,
    setValue,
    getValues,
    trigger,
    formState: { errors, isSubmitting },
  } = useForm<CreateBookingFormValues, unknown, CreateBookingInput>({
    resolver: zodResolver(createBookingSchema),
    defaultValues: {
      businessId: business.id,
      serviceId: activeService?.id ?? "",
      staffId: null,
      startAt: "",
      customerName: defaultCustomer.name,
      customerEmail: defaultCustomer.email,
      customerPhone: defaultCustomer.phone,
      notes: "",
    },
  });

  useEffect(() => {
    if (activeService) {
      setValue("serviceId", activeService.id);
    }
  }, [activeService, setValue]);

  useEffect(() => {
    if (!activeService || !selectedDate) {
      return;
    }

    let cancelled = false;
    const params = new URLSearchParams({
      serviceId: activeService.id,
      date: selectedDate,
    });
    if (selectedStaffId) {
      params.set("staffId", selectedStaffId);
    }

    Promise.resolve().then(() => {
      if (cancelled) return;
      setLoadingSlots(true);
      setSlotsError(null);
      setSelectedSlot(null);
      setValue("startAt", "");
    });

    fetch(
      `/api/v1/businesses/${encodeURIComponent(business.slug)}/availability?${params.toString()}`,
    )
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok) {
          setSlots([]);
          setSlotsError(
            json?.error?.message ?? "Unable to check available time slots.",
          );
          setLoadingSlots(false);
          return;
        }
        setSlots(json?.data?.slots ?? []);
        setIsClosedDay(Boolean(json?.data?.isClosed));
        setLoadingSlots(false);
      })
      .catch(() => {
        if (!cancelled) {
          setSlots([]);
          setSlotsError("Network error while loading available slots.");
          setLoadingSlots(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeService,
    business.slug,
    selectedDate,
    selectedStaffId,
    reloadNonce,
    setValue,
  ]);

  function handleSlotSelect(slot: AvailabilitySlot) {
    setSelectedSlot(slot);
    setValue("startAt", slot.startAt, { shouldValidate: true });
    setValue("staffId", selectedStaffId || null);
    setSubmitError(null);
  }

  function handleContinueToDetails() {
    setSubmitError(null);
    if (!selectedSlot) {
      setSubmitError("Please choose an available time slot first.");
      return;
    }
    setStep("details");
  }

  async function handleProceedToReview() {
    setSubmitError(null);
    const valid = await trigger([
      "serviceId",
      "startAt",
      "customerName",
      "customerEmail",
      "customerPhone",
      "notes",
    ]);
    if (valid) {
      setStep("review");
    }
  }

  async function onConfirmBooking(values: CreateBookingInput) {
    setSubmitError(null);

    let response: Response;
    try {
      response = await fetch("/api/v1/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
    } catch {
      setSubmitError("Network error while confirming booking. Please try again.");
      return;
    }

    const json = await response.json().catch(() => null);
    if (!response.ok) {
      if (response.status === 409) {
        setStep("schedule");
        setSelectedSlot(null);
        setValue("startAt", "");
        setReloadNonce((n) => n + 1);
        toast({
          title: "Slot no longer available",
          description: "Another customer booked that time. Pick another open slot.",
          variant: "error",
        });
      }
      setSubmitError(json?.error?.message ?? "Unable to confirm your booking.");
      return;
    }

    const booking = json.data.booking as BookingResult;
    setConfirmation(booking);
    setStep("confirmed");
    toast({
      title:
        booking.status === "pending"
          ? "Booking request submitted"
          : "Appointment confirmed",
      description: `Reference ${booking.bookingCode}`,
      variant: "success",
    });
  }

  function handleResetBooking() {
    setConfirmation(null);
    setSelectedSlot(null);
    setValue("startAt", "");
    setValue("notes", "");
    setSubmitError(null);
    setStep("schedule");
    setReloadNonce((n) => n + 1);
  }

  if (bookableServices.length === 0) {
    return (
      <Card id="book-appointment" className="border-border bg-card">
        <CardHeader>
          <CardTitle className="text-lg font-semibold">
            {categoryConfig.bookingCtaLabel}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <EmptyState
            icon={Calendar}
            title="Online booking unavailable"
            description="Appointment scheduling will open once this business publishes bookable services."
          />
        </CardContent>
      </Card>
    );
  }

  if (step === "confirmed" && confirmation) {
    return (
      <Card id="book-appointment" className="border-emerald-200 bg-card dark:border-emerald-900">
        <CardHeader className="space-y-2 border-b border-border pb-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
              <CardTitle className="text-xl font-semibold">
                {confirmation.status === "pending"
                  ? "Booking Request Received"
                  : "Booking Confirmed"}
              </CardTitle>
            </div>
            <Badge
              variant="outline"
              className={
                confirmation.status === "pending"
                  ? "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
                  : "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
              }
            >
              {confirmation.status === "pending"
                ? "Pending Approval"
                : "Confirmed"}
            </Badge>
          </div>
          <CardDescription>
            Save your reference number for arrival check-in or rescheduling
            inquiries.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-5 pt-5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/20 bg-accent px-4 py-3.5">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Reference Number
              </p>
              <p className="mt-0.5 font-mono text-2xl font-semibold tracking-tight text-primary tabular-nums">
                {confirmation.bookingCode}
              </p>
            </div>
            <CopyCodeButton code={confirmation.bookingCode} />
          </div>

          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted-foreground">Service</dt>
              <dd className="font-medium text-foreground">
                {confirmation.serviceName}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Price</dt>
              <dd className="font-medium text-foreground tabular-nums">
                {Number(confirmation.price) > 0
                  ? `${Number(confirmation.price).toFixed(2)} ${confirmation.currency}`
                  : "Free"}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted-foreground">
                Scheduled Time ({confirmation.timezone})
              </dt>
              <dd className="font-medium text-foreground">
                {formatInZone(confirmation.startAt, confirmation.timezone)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Customer</dt>
              <dd className="text-foreground">{confirmation.customerName}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Contact</dt>
              <dd className="text-foreground">
                {confirmation.customerEmail} · {confirmation.customerPhone}
              </dd>
            </div>
          </dl>

          <div className="flex flex-wrap gap-3 border-t border-border pt-4">
            {confirmation.checkinToken &&
              confirmation.status !== "pending_payment" && (
                <Button variant="outline" size="sm" asChild>
                  <Link
                    href={`/bookings/${confirmation.checkinToken}`}
                    prefetch={false}
                  >
                    View Booking Pass
                    <ExternalLink className="ml-1.5 h-3.5 w-3.5" />
                  </Link>
                </Button>
              )}
            <Button type="button" size="sm" onClick={handleResetBooking}>
              Book Another Appointment
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  const requiresSignInBlock = business.require_account_for_booking && !isSignedIn;
  const reviewValues = getValues();
  const stepsList = [
    { key: "schedule", label: "1. Service & Time" },
    { key: "details", label: "2. Your Details" },
    { key: "review", label: "3. Review" },
  ] as const;

  const selectedStaffName = selectedStaffId
    ? (staff.find((s) => s.id === selectedStaffId)?.display_name ?? "Selected staff")
    : "First available";

  return (
    <Card id="book-appointment" className="border-border bg-card shadow-xs">
      <CardHeader className="space-y-4 border-b border-border pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-lg font-semibold">
              {categoryConfig.bookingCtaLabel}
            </CardTitle>
            <CardDescription className="mt-0.5 text-xs">
              {business.auto_confirm_bookings
                ? "Instant confirmation · Conflict-free time slots"
                : "Booking requests reviewed by the business"}
            </CardDescription>
          </div>
          <Badge variant="outline" className="text-[11px] font-normal">
            {business.timezone}
          </Badge>
        </div>

        <nav aria-label="Booking progress">
          <ol className="grid grid-cols-3 gap-2 text-xs">
            {stepsList.map((s) => {
              const current = step === s.key;
              const completed =
                (step === "details" && s.key === "schedule") ||
                (step === "review" && s.key !== "review");
              return (
                <li
                  key={s.key}
                  aria-current={current ? "step" : undefined}
                  className={`rounded-md border px-2.5 py-1.5 text-center font-medium transition-colors ${
                    current
                      ? "border-primary bg-primary text-primary-foreground"
                      : completed
                        ? "border-primary/25 bg-accent text-accent-foreground"
                        : "border-border bg-muted/40 text-muted-foreground"
                  }`}
                >
                  {s.label}
                </li>
              );
            })}
          </ol>
        </nav>
      </CardHeader>

      <CardContent className="space-y-5 pt-5">
        {requiresSignInBlock && (
          <div
            role="status"
            className="flex flex-col justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200 sm:flex-row sm:items-center"
          >
            <div className="flex items-start gap-2">
              <Lock className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                This business requires a signed-in customer account to complete
                bookings.
              </span>
            </div>
            <Button size="sm" variant="outline" asChild className="shrink-0">
              <Link
                href={`/auth/login?next=${encodeURIComponent(`/b/${business.slug}`)}`}
              >
                Sign in to book
              </Link>
            </Button>
          </div>
        )}

        {submitError && (
          <div
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
          >
            {submitError}
          </div>
        )}

        <form onSubmit={handleSubmit(onConfirmBooking)} noValidate>
          {step === "schedule" && (
            <div className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="booking-service">Service</Label>
                  <select
                    id="booking-service"
                    value={activeService?.id ?? ""}
                    onChange={(e) => onSelectServiceId(e.target.value)}
                    className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {bookableServices.map((svc) => (
                      <option key={svc.id} value={svc.id}>
                        {svc.name} ({svc.duration_minutes} min ·{" "}
                        {Number(svc.price) > 0
                          ? `${Number(svc.price).toFixed(2)} ${svc.currency}`
                          : "Free"}
                        )
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="booking-date">Date</Label>
                  <Input
                    id="booking-date"
                    type="date"
                    min={minDate}
                    max={maxDate}
                    value={selectedDate}
                    onChange={(e) => setSelectedDate(e.target.value)}
                    className="h-10"
                  />
                </div>
              </div>

              {staff.length > 1 && (
                <div className="space-y-1.5">
                  <Label htmlFor="booking-staff">Preferred Staff Member</Label>
                  <select
                    id="booking-staff"
                    value={selectedStaffId}
                    onChange={(e) => setSelectedStaffId(e.target.value)}
                    className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="">First Available</option>
                    {staff.map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.display_name}
                        {member.job_title ? ` (${member.job_title})` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <Label className="flex items-center gap-1.5">
                    <Clock className="h-3.5 w-3.5 text-primary" />
                    Available Time Slots
                  </Label>
                  <span className="font-mono text-xs text-muted-foreground">
                    {selectedDate}
                  </span>
                </div>

                {loadingSlots ? (
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                    {Array.from({ length: 8 }).map((_, idx) => (
                      <div
                        key={idx}
                        className="h-9 animate-pulse rounded-md border border-border bg-muted/60"
                      />
                    ))}
                  </div>
                ) : slotsError ? (
                  <div
                    role="alert"
                    className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-xs text-destructive"
                  >
                    {slotsError}
                  </div>
                ) : slots.length === 0 ? (
                  <EmptyState
                    icon={Clock}
                    title={
                      isClosedDay
                        ? "Business closed on this date"
                        : "No slots open on this date"
                    }
                    description={
                      isClosedDay
                        ? "This business is closed on the selected date. Choose another date."
                        : "All appointment windows are booked or past the booking notice cutoff."
                    }
                  />
                ) : (
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                    {slots.map((slot) => {
                      const isSelected = selectedSlot?.startAt === slot.startAt;
                      return (
                        <button
                          key={slot.startAt}
                          type="button"
                          onClick={() => handleSlotSelect(slot)}
                          aria-pressed={isSelected}
                          className={`min-h-10 rounded-lg border px-2.5 py-2 text-xs font-medium tabular-nums transition-colors ${
                            isSelected
                              ? "border-primary bg-primary text-primary-foreground shadow-xs"
                              : "border-border bg-background text-foreground hover:border-primary/40 hover:bg-accent"
                          }`}
                        >
                          {slot.label}
                        </button>
                      );
                    })}
                  </div>
                )}
                {errors.startAt && (
                  <p className="text-xs text-destructive">
                    {errors.startAt.message}
                  </p>
                )}
              </div>

              <Button
                type="button"
                className="h-10 w-full"
                disabled={requiresSignInBlock || !selectedSlot}
                onClick={handleContinueToDetails}
              >
                Continue to Your Details
                <ArrowRight className="ml-1.5 h-4 w-4" />
              </Button>
            </div>
          )}

          {step === "details" && (
            <div className="space-y-4">
              {selectedSlot && activeService && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-xs">
                  <div>
                    <span className="font-semibold text-foreground">
                      {activeService.name}
                    </span>
                    <span className="text-muted-foreground">
                      {" "}
                      · {formatInZone(selectedSlot.startAt, business.timezone)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setStep("schedule")}
                    className="font-medium text-primary hover:underline"
                  >
                    Change time
                  </button>
                </div>
              )}

              <div className="grid gap-3.5 sm:grid-cols-2">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="cust-name">Full name</Label>
                  <Input
                    id="cust-name"
                    type="text"
                    autoComplete="name"
                    placeholder="Alex Rivera"
                    {...register("customerName")}
                  />
                  {errors.customerName && (
                    <p className="text-xs text-destructive">
                      {errors.customerName.message}
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="cust-email">Email</Label>
                  <Input
                    id="cust-email"
                    type="email"
                    autoComplete="email"
                    placeholder="alex@example.com"
                    {...register("customerEmail")}
                  />
                  {errors.customerEmail && (
                    <p className="text-xs text-destructive">
                      {errors.customerEmail.message}
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="cust-phone">Phone number</Label>
                  <Input
                    id="cust-phone"
                    type="tel"
                    autoComplete="tel"
                    inputMode="tel"
                    placeholder="+1 617 555 0199"
                    {...register("customerPhone")}
                  />
                  {errors.customerPhone && (
                    <p className="text-xs text-destructive">
                      {errors.customerPhone.message}
                    </p>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="cust-notes">{categoryConfig.notesLabel}</Label>
                <Textarea
                  id="cust-notes"
                  rows={3}
                  placeholder={categoryConfig.notesPlaceholder}
                  {...register("notes")}
                />
                {errors.notes && (
                  <p className="text-xs text-destructive">
                    {errors.notes.message}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap gap-3 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setStep("schedule")}
                >
                  <ArrowLeft className="mr-1.5 h-4 w-4" />
                  Back
                </Button>
                <Button
                  type="button"
                  className="flex-1"
                  disabled={requiresSignInBlock}
                  onClick={handleProceedToReview}
                >
                  Review Booking Details
                  <ArrowRight className="ml-1.5 h-4 w-4" />
                </Button>
              </div>
            </div>
          )}

          {step === "review" && (
            <div className="space-y-4">
              <div className="rounded-xl border border-border bg-muted/35 p-4 text-sm">
                <dl className="grid gap-3.5 sm:grid-cols-2">
                  <div>
                    <dt className="text-xs text-muted-foreground">Business</dt>
                    <dd className="font-medium text-foreground">
                      {business.name}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Service</dt>
                    <dd className="font-medium text-foreground">
                      {activeService?.name} ({activeService?.duration_minutes}{" "}
                      min)
                    </dd>
                  </div>
                  {staff.length > 1 && (
                    <div>
                      <dt className="text-xs text-muted-foreground">Provider</dt>
                      <dd className="flex items-center gap-1.5 font-medium text-foreground">
                        <UserCheck className="h-3.5 w-3.5 text-primary" />
                        {selectedStaffName}
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt className="text-xs text-muted-foreground">Price</dt>
                    <dd className="font-semibold text-foreground tabular-nums">
                      {activeService && Number(activeService.price) > 0
                        ? `${Number(activeService.price).toFixed(2)} ${activeService.currency}`
                        : "Free"}
                    </dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-muted-foreground">
                      Selected Time ({business.timezone})
                    </dt>
                    <dd className="font-medium text-foreground">
                      {selectedSlot
                        ? formatInZone(selectedSlot.startAt, business.timezone)
                        : ""}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Customer</dt>
                    <dd className="text-foreground">
                      {reviewValues.customerName}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Contact</dt>
                    <dd className="text-foreground">
                      {reviewValues.customerEmail} ·{" "}
                      {reviewValues.customerPhone}
                    </dd>
                  </div>
                  {reviewValues.notes && (
                    <div className="sm:col-span-2">
                      <dt className="text-xs text-muted-foreground">Notes</dt>
                      <dd className="text-foreground">{reviewValues.notes}</dd>
                    </div>
                  )}
                </dl>
              </div>

              <div className="flex flex-wrap gap-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setStep("details")}
                  disabled={isSubmitting}
                >
                  <ArrowLeft className="mr-1.5 h-4 w-4" />
                  Edit Details
                </Button>
                <Button
                  type="submit"
                  className="flex-1"
                  disabled={isSubmitting || requiresSignInBlock}
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Confirming...
                    </>
                  ) : business.auto_confirm_bookings ? (
                    "Confirm Booking"
                  ) : (
                    "Submit Booking Request"
                  )}
                </Button>
              </div>
            </div>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
