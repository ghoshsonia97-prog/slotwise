"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  XCircle,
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
  buildCheckoutDraftStorageKey,
  formatHoldCountdown,
  getCheckoutHoldRemainingMs,
  isOnlinePaymentEligibleForService,
  isPaymentHoldReusable,
  loadRazorpayCheckoutScript,
  type OnlinePaymentAvailabilityConfig,
  type RazorpayPaymentFailedPayload,
  type RazorpayPaymentSuccessResponse,
} from "@/lib/payments/razorpay-checkout-client";
import {
  createBookingSchema,
  type CreateBookingFormValues,
  type CreateBookingInput,
} from "@/schemas/booking";
import type { ServiceMode, Tables } from "@/types/database";

function createCheckoutIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `chk_${crypto.randomUUID().replace(/-/g, "")}`;
  }
  return `chk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

interface ActiveCheckoutHold {
  appointmentId: string;
  paymentOrderId: string;
  bookingCode: string;
  providerOrderId: string | null;
  publicToken: string | null;
  expectedAmountSubunits: number;
  currency: string;
  paymentExpiresAt: string | null;
}

interface PendingVerificationDraft {
  hold: ActiveCheckoutHold;
  values: CreateBookingInput;
  response: RazorpayPaymentSuccessResponse;
}

type CheckoutPhase =
  | "idle"
  | "reserving"
  | "opening_modal"
  | "awaiting_payment"
  | "verifying"
  | "payment_interrupted"
  | "session_expired"
  | "cancelling_hold";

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
  onlinePaymentConfig?: OnlinePaymentAvailabilityConfig;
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
  onlinePaymentConfig,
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
  const [checkoutIdempotencyKey, setCheckoutIdempotencyKey] = useState<string>(
    () => createCheckoutIdempotencyKey(),
  );
  const [activeHold, setActiveHold] = useState<ActiveCheckoutHold | null>(null);
  const [pendingVerification, setPendingVerification] =
    useState<PendingVerificationDraft | null>(null);
  const [checkoutPhase, setCheckoutPhase] = useState<CheckoutPhase>("idle");
  const [paymentMessage, setPaymentMessage] = useState<string | null>(null);
  const [holdRemainingMs, setHoldRemainingMs] = useState<number | null>(null);
  const lastFilterKeyRef = useRef<string>("");
  const draftHydratedRef = useRef<boolean>(false);
  const skipFilterResetUntilMatchRef = useRef<string | null>(null);

  const activeService =
    bookableServices.find((s) => s.id === selectedServiceId) ??
    bookableServices[0] ??
    null;

  const isOnlineCheckoutFlow = isOnlinePaymentEligibleForService(
    onlinePaymentConfig,
    activeService,
  );
  const isCheckoutBusy =
    checkoutPhase === "reserving" ||
    checkoutPhase === "opening_modal" ||
    checkoutPhase === "awaiting_payment" ||
    checkoutPhase === "verifying" ||
    checkoutPhase === "cancelling_hold";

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

  // Persist active payment hold / pending verification across accidental refreshes.
  useEffect(() => {
    if (typeof window === "undefined" || draftHydratedRef.current) {
      return;
    }
    draftHydratedRef.current = true;
    try {
      const raw = window.sessionStorage.getItem(
        buildCheckoutDraftStorageKey(business.id),
      );
      if (!raw) return;
      const saved = JSON.parse(raw) as {
        date?: string;
        staffId?: string;
        slot?: AvailabilitySlot;
        values?: CreateBookingInput;
        idempotencyKey?: string;
        hold?: ActiveCheckoutHold | null;
        pendingVerification?: PendingVerificationDraft | null;
      };
      const candidateHold = saved.pendingVerification?.hold ?? saved.hold ?? null;
      if (!candidateHold || !saved.slot || !saved.values) {
        window.sessionStorage.removeItem(
          buildCheckoutDraftStorageKey(business.id),
        );
        return;
      }
      if (!saved.pendingVerification && !isPaymentHoldReusable(candidateHold)) {
        window.sessionStorage.removeItem(
          buildCheckoutDraftStorageKey(business.id),
        );
        return;
      }

      const restoredFilterKey = `${saved.values.serviceId}:${saved.date ?? selectedDate}:${saved.staffId ?? ""}`;
      skipFilterResetUntilMatchRef.current = restoredFilterKey;

      Promise.resolve().then(() => {
        if (saved.values?.serviceId) {
          onSelectServiceId(saved.values.serviceId);
        }
        if (saved.date) setSelectedDate(saved.date);
        if (typeof saved.staffId === "string") setSelectedStaffId(saved.staffId);
        if (saved.slot) setSelectedSlot(saved.slot);
        if (saved.values) {
          setValue("serviceId", saved.values.serviceId);
          setValue("staffId", saved.values.staffId ?? null);
          setValue("startAt", saved.values.startAt);
          setValue("customerName", saved.values.customerName);
          setValue("customerEmail", saved.values.customerEmail);
          setValue("customerPhone", saved.values.customerPhone);
          setValue("notes", saved.values.notes ?? "");
        }
        if (saved.idempotencyKey) setCheckoutIdempotencyKey(saved.idempotencyKey);
        setActiveHold(candidateHold);
        setPendingVerification(saved.pendingVerification ?? null);
        setCheckoutPhase("payment_interrupted");
        setPaymentMessage(
          saved.pendingVerification
            ? "Completed payment proof was preserved across page refresh. Click below to finish verification."
            : `Active reservation hold (${candidateHold.bookingCode}) restored. Complete payment before the hold timer ends.`,
        );
        setStep("review");
        lastFilterKeyRef.current = restoredFilterKey;
      });
    } catch {
      // Ignore malformed browser storage cleanly
    }
  }, [business.id, onSelectServiceId, selectedDate, setValue]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const key = buildCheckoutDraftStorageKey(business.id);
    if (!activeHold && !pendingVerification) {
      window.sessionStorage.removeItem(key);
      return;
    }
    try {
      const slot = selectedSlot;
      if (!slot) return;
      window.sessionStorage.setItem(
        key,
        JSON.stringify({
          date: selectedDate,
          staffId: selectedStaffId,
          slot,
          values: getValues(),
          idempotencyKey: checkoutIdempotencyKey,
          hold: activeHold,
          pendingVerification,
        }),
      );
    } catch {
      // Ignore storage quota issues
    }
  }, [
    activeHold,
    business.id,
    checkoutIdempotencyKey,
    getValues,
    pendingVerification,
    selectedDate,
    selectedSlot,
    selectedStaffId,
  ]);

  // Countdown timer for active pending_payment holds; fail cleanly on expiry.
  useEffect(() => {
    if (!activeHold?.paymentExpiresAt) {
      Promise.resolve().then(() => setHoldRemainingMs(null));
      return;
    }
    const tick = () => {
      const remaining = getCheckoutHoldRemainingMs(activeHold.paymentExpiresAt);
      setHoldRemainingMs(remaining);
      if (
        remaining !== null &&
        remaining <= 0 &&
        !pendingVerification &&
        checkoutPhase !== "verifying" &&
        checkoutPhase !== "cancelling_hold"
      ) {
        setActiveHold(null);
        setCheckoutPhase("session_expired");
        setCheckoutIdempotencyKey(createCheckoutIdempotencyKey());
        setPaymentMessage(
          "Your temporary payment hold expired before payment completed. Please pick a time slot to start a fresh booking.",
        );
      }
    };
    Promise.resolve().then(tick);
    const interval = window.setInterval(tick, 1000);
    return () => window.clearInterval(interval);
  }, [activeHold, checkoutPhase, pendingVerification]);

  useEffect(() => {
    if (activeService) {
      setValue("serviceId", activeService.id);
    }
  }, [activeService, setValue]);

  useEffect(() => {
    if (!activeService || !selectedDate) {
      return;
    }

    const filterKey = `${activeService.id}:${selectedDate}:${selectedStaffId}`;
    let filtersChanged = lastFilterKeyRef.current !== filterKey;
    if (skipFilterResetUntilMatchRef.current !== null) {
      if (skipFilterResetUntilMatchRef.current === filterKey) {
        skipFilterResetUntilMatchRef.current = null;
      }
      filtersChanged = false;
    }
    lastFilterKeyRef.current = filterKey;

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
      if (filtersChanged) {
        setStep((prev) =>
          prev === "details" || prev === "review" ? "schedule" : prev,
        );
        setSelectedSlot(null);
        setValue("startAt", "");
        setActiveHold(null);
        setPendingVerification(null);
        setCheckoutPhase("idle");
        setPaymentMessage(null);
        setCheckoutIdempotencyKey(createCheckoutIdempotencyKey());
      }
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
    setPaymentMessage(null);
    setActiveHold(null);
    setPendingVerification(null);
    setCheckoutPhase("idle");
    setCheckoutIdempotencyKey(createCheckoutIdempotencyKey());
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

  async function verifyRazorpaySuccess(
    hold: ActiveCheckoutHold,
    values: CreateBookingInput,
    rzpResponse: RazorpayPaymentSuccessResponse,
  ) {
    setCheckoutPhase("verifying");
    setSubmitError(null);
    setPaymentMessage(null);

    let verifyRes: Response;
    try {
      verifyRes = await fetch("/api/v1/payments/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appointmentId: hold.appointmentId,
          razorpayOrderId: rzpResponse.razorpay_order_id,
          razorpayPaymentId: rzpResponse.razorpay_payment_id,
          razorpaySignature: rzpResponse.razorpay_signature,
        }),
      });
    } catch {
      setPendingVerification({ hold, values, response: rzpResponse });
      setCheckoutPhase("payment_interrupted");
      setSubmitError(
        "Your payment succeeded with Razorpay, but a network error interrupted server verification. Click Verify Completed Payment to finish confirming your booking.",
      );
      return;
    }

    const json = await verifyRes.json().catch(() => null);
    if (!verifyRes.ok || !json?.data?.verification) {
      if (verifyRes.status >= 500) {
        setPendingVerification({ hold, values, response: rzpResponse });
        setCheckoutPhase("payment_interrupted");
        setSubmitError(
          "Temporary server error while verifying your completed payment. Click Verify Completed Payment to retry safely.",
        );
        return;
      }
      setPendingVerification(null);
      setCheckoutPhase("idle");
      setActiveHold(null);
      setCheckoutIdempotencyKey(createCheckoutIdempotencyKey());
      setSubmitError(
        json?.error?.message ??
          "Payment verification failed. Your booking was not confirmed.",
      );
      if (verifyRes.status === 409) {
        setReloadNonce((n) => n + 1);
      }
      return;
    }

    const v = json.data.verification as {
      outcome: string;
      appointmentId: string;
      status: string;
      bookingCode: string;
      checkinToken: string | null;
    };

    const booking: BookingResult = {
      id: v.appointmentId,
      bookingCode: v.bookingCode,
      checkinToken: v.checkinToken ?? null,
      status: v.status,
      serviceName: activeService?.name ?? "Service",
      price: Number(activeService?.price ?? hold.expectedAmountSubunits / 100),
      currency: hold.currency,
      startAt: values.startAt,
      endAt: selectedSlot?.endAt ?? values.startAt,
      timezone: business.timezone,
      customerName: values.customerName,
      customerEmail: values.customerEmail,
      customerPhone: values.customerPhone,
      notes: values.notes ?? null,
      businessName: business.name,
      businessSlug: business.slug,
    };

    setPendingVerification(null);
    setActiveHold(null);
    setCheckoutPhase("idle");
    setConfirmation(booking);
    setStep("confirmed");
    toast({
      title:
        booking.status === "pending"
          ? "Payment verified · Request submitted"
          : "Payment verified · Booking confirmed",
      description: `Reference ${booking.bookingCode}`,
      variant: "success",
    });
  }

  async function openRazorpayModal(
    hold: ActiveCheckoutHold,
    values: CreateBookingInput,
  ) {
    if (!hold.publicToken || !hold.providerOrderId) {
      setCheckoutPhase("payment_interrupted");
      setSubmitError(
        "Missing Razorpay merchant checkout credentials for this order. Please try again.",
      );
      return;
    }

    setCheckoutPhase("opening_modal");
    setSubmitError(null);

    let RazorpayCtor: Awaited<ReturnType<typeof loadRazorpayCheckoutScript>>;
    try {
      RazorpayCtor = await loadRazorpayCheckoutScript();
    } catch (err) {
      setCheckoutPhase("payment_interrupted");
      setSubmitError(
        err instanceof Error
          ? err.message
          : "Unable to load Razorpay Checkout.",
      );
      return;
    }

    let settled = false;
    setCheckoutPhase("awaiting_payment");

    try {
      const rzp = new RazorpayCtor({
        key: hold.publicToken,
        amount: hold.expectedAmountSubunits,
        currency: hold.currency,
        name: business.name,
        description: `${activeService?.name ?? "Appointment"} · ${hold.bookingCode}`,
        order_id: hold.providerOrderId,
        prefill: {
          name: values.customerName,
          email: values.customerEmail,
          contact: values.customerPhone,
        },
        notes: {
          appointmentId: hold.appointmentId,
          paymentOrderId: hold.paymentOrderId,
          bookingCode: hold.bookingCode,
        },
        theme: {
          color: "#1B4332",
        },
        modal: {
          confirm_close: true,
          ondismiss: () => {
            if (settled) return;
            setCheckoutPhase("payment_interrupted");
            setPaymentMessage(
              `Checkout was closed before payment completed. Your slot hold (${hold.bookingCode}) remains active briefly — you can retry payment or release the hold.`,
            );
          },
        },
        handler: async (response) => {
          settled = true;
          await verifyRazorpaySuccess(hold, values, response);
        },
      });

      rzp.on?.("payment.failed", (payload: RazorpayPaymentFailedPayload) => {
        if (settled) return;
        settled = true;
        const reason =
          payload?.error?.description ||
          payload?.error?.reason ||
          "Payment could not be completed.";
        setCheckoutPhase("payment_interrupted");
        setPaymentMessage(
          `${reason} Your booking details were preserved so you can retry payment or release the slot.`,
        );
        toast({
          title: "Payment failed",
          description: reason,
          variant: "error",
        });
      });

      rzp.open();
    } catch (err) {
      settled = true;
      setCheckoutPhase("payment_interrupted");
      setSubmitError(
        err instanceof Error
          ? err.message
          : "Unable to open Razorpay payment window.",
      );
    }
  }

  async function startOnlinePaymentCheckout(values: CreateBookingInput) {
    setSubmitError(null);
    setPaymentMessage(null);

    if (pendingVerification) {
      await verifyRazorpaySuccess(
        pendingVerification.hold,
        pendingVerification.values,
        pendingVerification.response,
      );
      return;
    }

    if (activeHold) {
      if (isPaymentHoldReusable(activeHold)) {
        await openRazorpayModal(activeHold, values);
        return;
      }
      setActiveHold(null);
      setCheckoutPhase("session_expired");
      setCheckoutIdempotencyKey(createCheckoutIdempotencyKey());
      setPaymentMessage(
        "Your temporary payment hold expired before checkout completed. Please choose a time slot to start a fresh reservation.",
      );
      return;
    }

    setCheckoutPhase("reserving");

    let response: Response;
    try {
      response = await fetch("/api/v1/payments/checkout", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...values,
          idempotencyKey: checkoutIdempotencyKey,
        }),
      });
    } catch {
      setCheckoutPhase(activeHold ? "payment_interrupted" : "idle");
      setSubmitError(
        "Network error while creating payment session. Please try again.",
      );
      return;
    }

    const json = await response.json().catch(() => null);
    if (!response.ok || !json?.data?.checkout) {
      setCheckoutPhase("idle");
      if (response.status === 409) {
        setActiveHold(null);
        setCheckoutIdempotencyKey(createCheckoutIdempotencyKey());
        if (json?.error?.code === "SLOT_CONFLICT") {
          setStep("schedule");
          setSelectedSlot(null);
          setValue("startAt", "");
          setReloadNonce((n) => n + 1);
        }
      }
      setSubmitError(
        json?.error?.message ?? "Unable to initialize online payment.",
      );
      return;
    }

    const checkout = json.data.checkout as ActiveCheckoutHold & {
      outcome: "checkout_ready" | "already_paid";
    };

    if (checkout.outcome === "already_paid") {
      setActiveHold(null);
      setCheckoutPhase("idle");
      setConfirmation({
        id: checkout.appointmentId,
        bookingCode: checkout.bookingCode,
        checkinToken: null,
        status: business.auto_confirm_bookings ? "confirmed" : "pending",
        serviceName: activeService?.name ?? "Service",
        price: Number(
          activeService?.price ?? checkout.expectedAmountSubunits / 100,
        ),
        currency: checkout.currency,
        startAt: values.startAt,
        endAt: selectedSlot?.endAt ?? values.startAt,
        timezone: business.timezone,
        customerName: values.customerName,
        customerEmail: values.customerEmail,
        customerPhone: values.customerPhone,
        notes: values.notes ?? null,
        businessName: business.name,
        businessSlug: business.slug,
      });
      setStep("confirmed");
      return;
    }

    setActiveHold(checkout);
    await openRazorpayModal(checkout, values);
  }

  async function handleReleaseActiveHold() {
    if (!activeHold) return;
    setCheckoutPhase("cancelling_hold");
    setSubmitError(null);
    setPaymentMessage(null);

    try {
      const res = await fetch("/api/v1/payments/cancel", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appointmentId: activeHold.appointmentId,
          providerOrderId: activeHold.providerOrderId ?? "",
          reason: "Customer cancelled payment checkout",
        }),
      });

      if (!res.ok) {
        const json = await res.json().catch(() => null);
        setSubmitError(
          json?.error?.message ?? "Unable to release reservation hold.",
        );
        setCheckoutPhase("payment_interrupted");
        return;
      }

      setPendingVerification(null);
      setActiveHold(null);
      setCheckoutPhase("idle");
      setCheckoutIdempotencyKey(createCheckoutIdempotencyKey());
      setReloadNonce((n) => n + 1);
      toast({
        title: "Reservation hold released",
        description: "You can edit your booking details or pick another slot.",
        variant: "success",
      });
    } catch {
      setCheckoutPhase("payment_interrupted");
      setSubmitError("Network error while cancelling reservation hold.");
    }
  }

  async function onConfirmBooking(values: CreateBookingInput) {
    if (isCheckoutBusy) return;

    if (isOnlineCheckoutFlow) {
      await startOnlinePaymentCheckout(values);
      return;
    }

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
    setPendingVerification(null);
    setActiveHold(null);
    setCheckoutPhase("idle");
    setPaymentMessage(null);
    setCheckoutIdempotencyKey(createCheckoutIdempotencyKey());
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

        <form
          onSubmit={(e) => {
            if (step === "schedule") {
              e.preventDefault();
              if (selectedSlot && !requiresSignInBlock) {
                handleContinueToDetails();
              }
              return;
            }
            if (step === "details") {
              e.preventDefault();
              void handleProceedToReview();
              return;
            }
            return handleSubmit(onConfirmBooking)(e);
          }}
          noValidate
        >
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
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-muted-foreground">Payment Summary</dt>
                    <dd className="mt-1 space-y-1 text-foreground">
                      {isOnlineCheckoutFlow ? (
                        <div className="rounded-md border border-border/80 bg-card/80 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
                            <span className="inline-flex items-center gap-1.5 text-primary">
                              <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                              Pay Online via Razorpay
                            </span>
                            <span className="tabular-nums">
                              {Number(activeService?.price ?? 0).toFixed(2)}{" "}
                              {activeService?.currency}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">
                            Direct payment to {business.name} (no extra Slotwise
                            booking fee). Your slot is held temporarily during
                            checkout.
                          </p>
                        </div>
                      ) : activeService && Number(activeService.price) > 0 ? (
                        <span className="font-medium">
                          Pay at Venue ({Number(activeService.price).toFixed(2)}{" "}
                          {activeService.currency})
                        </span>
                      ) : (
                        <span className="font-medium">No payment required</span>
                      )}
                    </dd>
                  </div>
                </dl>
              </div>

              {paymentMessage && (
                <div
                  role={checkoutPhase === "session_expired" ? "alert" : "status"}
                  className={`space-y-2 rounded-lg border px-3.5 py-3 text-xs ${
                    checkoutPhase === "session_expired"
                      ? "border-destructive/30 bg-destructive/10 text-destructive"
                      : "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
                  }`}
                >
                  <p className="font-medium">{paymentMessage}</p>
                  {activeHold && (
                    <p className="text-[11px] opacity-85">
                      Reservation reference:{" "}
                      <span className="font-mono font-semibold">
                        {activeHold.bookingCode}
                      </span>
                      {holdRemainingMs !== null
                        ? ` · Time remaining ${formatHoldCountdown(holdRemainingMs)}`
                        : activeHold.paymentExpiresAt
                          ? ` · Hold expires ${formatInZone(activeHold.paymentExpiresAt, business.timezone)}`
                          : ""}
                    </p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap gap-3">
                {checkoutPhase === "session_expired" ? (
                  <Button
                    type="button"
                    className="flex-1"
                    onClick={handleResetBooking}
                  >
                    <RefreshCw className="mr-1.5 h-4 w-4" />
                    Choose Another Time Slot
                  </Button>
                ) : activeHold && checkoutPhase === "payment_interrupted" && !pendingVerification ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleReleaseActiveHold}
                    disabled={isCheckoutBusy}
                  >
                    <XCircle className="mr-1.5 h-4 w-4" />
                    Cancel Hold
                  </Button>
                ) : !pendingVerification ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setStep("details")}
                    disabled={isSubmitting || isCheckoutBusy}
                  >
                    <ArrowLeft className="mr-1.5 h-4 w-4" />
                    Edit Details
                  </Button>
                ) : null}

                {checkoutPhase !== "session_expired" && (
                  <Button
                    type="submit"
                    className="flex-1"
                    disabled={isSubmitting || isCheckoutBusy || requiresSignInBlock}
                  >
                    {checkoutPhase === "reserving" ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        Reserving slot &amp; creating order...
                      </>
                    ) : checkoutPhase === "opening_modal" ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        Loading Razorpay Checkout...
                      </>
                    ) : checkoutPhase === "awaiting_payment" ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        Complete payment in Razorpay window...
                      </>
                    ) : checkoutPhase === "verifying" ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        Verifying payment...
                      </>
                    ) : checkoutPhase === "cancelling_hold" ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        Releasing reservation hold...
                      </>
                    ) : pendingVerification ? (
                      <>
                        <ShieldCheck className="mr-2 h-4 w-4" />
                        Verify Completed Payment
                      </>
                    ) : checkoutPhase === "payment_interrupted" ? (
                      <>
                        <RefreshCw className="mr-2 h-4 w-4" />
                        Retry Payment ({Number(activeService?.price ?? 0).toFixed(2)}{" "}
                        {activeService?.currency})
                      </>
                    ) : isSubmitting ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        Confirming...
                      </>
                    ) : isOnlineCheckoutFlow ? (
                      <>
                        <ShieldCheck className="mr-2 h-4 w-4" />
                        Pay {Number(activeService?.price ?? 0).toFixed(2)}{" "}
                        {activeService?.currency} &amp; Confirm
                      </>
                    ) : business.auto_confirm_bookings ? (
                      "Confirm Booking"
                    ) : (
                      "Submit Booking Request"
                    )}
                  </Button>
                )}
              </div>
            </div>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
