"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import {
  AlertTriangle,
  Building2,
  CalendarDays,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Shield,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import type { UserBusinessMembership } from "@/lib/auth/guards";
import {
  BUSINESS_STATUS_BADGE,
  UPCOMING_APPOINTMENT_STATUSES,
  getAppointmentStatusBadge,
  isPendingPaymentStatus,
  type UIAppointmentStatus,
} from "@/lib/constants/business";
import { getSupportedTimezones } from "@/lib/constants/timezones";
import {
  updateProfileSchema,
  type UpdateProfileFormValues,
  type UpdateProfileInput,
} from "@/schemas/profile";
import type { AppointmentStatus, Tables } from "@/types/database";

interface CustomerAppointmentSummary {
  id: string;
  booking_code: string;
  checkin_token: string | null;
  service_name_snapshot: string;
  price_snapshot: number;
  currency_snapshot: string;
  start_at: string;
  end_at: string;
  status: UIAppointmentStatus;
  notes: string | null;
  cancellation_reason: string | null;
  business: {
    name: string;
    slug: string;
    timezone: string;
    isPublic?: boolean;
  } | null;
}

interface AccountDashboardProps {
  email: string;
  isEmailVerified: boolean;
  isPlatformAdmin: boolean;
  profile: Tables<"profiles"> | null;
  memberships: UserBusinessMembership[];
  appointments?: CustomerAppointmentSummary[];
  nowIso?: string;
  errorNotice?: string;
}

function formatAppointmentTime(iso: string, timeZone: string): string {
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

export function AccountDashboard({
  email,
  isEmailVerified,
  isPlatformAdmin,
  profile,
  memberships,
  appointments = [],
  nowIso = "",
  errorNotice,
}: AccountDashboardProps) {
  const router = useRouter();
  const { toast } = useToast();
  const timezones = getSupportedTimezones();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [resendState, setResendState] = useState<string | null>(null);
  const [isResending, setIsResending] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<UpdateProfileFormValues, unknown, UpdateProfileInput>({
    resolver: zodResolver(updateProfileSchema),
    defaultValues: {
      fullName: profile?.full_name ?? "",
      phone: profile?.phone ?? "",
      preferredTimezone: profile?.preferred_timezone ?? "UTC",
      emailRemindersEnabled: profile?.email_reminders_enabled ?? true,
    },
  });

  async function onSubmit(values: UpdateProfileInput) {
    setSaveError(null);
    setSaveSuccess(null);

    const response = await fetch("/api/v1/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });

    const json = await response.json().catch(() => null);
    if (!response.ok) {
      const msg = json?.error?.message ?? "Unable to save profile changes.";
      setSaveError(msg);
      toast({ title: "Save failed", description: msg, variant: "error" });
      return;
    }

    setSaveSuccess("Profile settings saved.");
    toast({ title: "Profile updated", variant: "success" });
    router.refresh();
  }

  async function handleResendVerification() {
    setIsResending(true);
    setResendState(null);
    try {
      const response = await fetch("/api/v1/auth/resend-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const json = await response.json().catch(() => null);
      setIsResending(false);
      setResendState(
        response.ok
          ? json?.data?.suppressed
            ? "Verification email delivery is suppressed in this isolated environment. No external email was sent."
            : "Verification email sent. Check your inbox."
          : (json?.error?.message ??
              "Unable to resend verification email right now."),
      );
    } catch {
      setIsResending(false);
      setResendState("Unable to resend verification email right now.");
    }
  }

  const pendingPaymentAppointments = appointments.filter((a) =>
    isPendingPaymentStatus(a.status),
  );
  const upcomingAppointments = appointments.filter(
    (a) =>
      !isPendingPaymentStatus(a.status) &&
      UPCOMING_APPOINTMENT_STATUSES.includes(a.status as AppointmentStatus) &&
      (!nowIso || a.start_at >= nowIso),
  );
  const cancelledAppointments = appointments.filter(
    (a) => a.status === "cancelled",
  );
  const pastAppointments = appointments.filter(
    (a) =>
      !isPendingPaymentStatus(a.status) &&
      a.status !== "cancelled" &&
      (!UPCOMING_APPOINTMENT_STATUSES.includes(a.status as AppointmentStatus) ||
        (Boolean(nowIso) && a.start_at < nowIso)),
  );

  function renderAppointmentList(
    list: CustomerAppointmentSummary[],
    emptyTitle: string,
    emptyDesc: string,
  ) {
    if (list.length === 0) {
      return (
        <EmptyState
          icon={CalendarDays}
          title={emptyTitle}
          description={emptyDesc}
          action={
            <Button variant="outline" size="sm" asChild>
              <Link href="/#directory">Browse verified businesses</Link>
            </Button>
          }
        />
      );
    }

    return (
      <ul className="space-y-3">
        {list.map((apt) => {
          const badge = getAppointmentStatusBadge(apt.status);
          const tz = apt.business?.timezone ?? "UTC";
          const formatted = formatAppointmentTime(apt.start_at, tz);
          const hasPass =
            Boolean(apt.checkin_token) && !isPendingPaymentStatus(apt.status);
          return (
            <li
              key={apt.id}
              className="rounded-xl border border-border bg-background/60 p-4 text-sm transition-colors hover:border-primary/30"
            >
              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold text-foreground">
                      {apt.service_name_snapshot}
                    </p>
                    <Badge variant="outline" className={badge.className}>
                      {badge.label}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {apt.business?.name ?? "Business"} · Reference{" "}
                    <span className="font-mono font-medium text-foreground">
                      {apt.booking_code}
                    </span>
                  </p>
                  <p className="text-xs font-medium text-foreground tabular-nums">
                    {formatted} ({tz})
                  </p>
                  {apt.notes && (
                    <p className="text-xs text-muted-foreground">
                      Notes: {apt.notes}
                    </p>
                  )}
                  {apt.cancellation_reason && (
                    <p className="text-xs text-destructive">
                      Reason: {apt.cancellation_reason}
                    </p>
                  )}
                </div>

                {hasPass ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <Button variant="outline" size="sm" asChild>
                      <Link
                        href={`/bookings/${apt.checkin_token}`}
                        prefetch={false}
                      >
                        View Booking Pass
                        <ExternalLink className="ml-1.5 h-3 w-3" />
                      </Link>
                    </Button>
                  </div>
                ) : isPendingPaymentStatus(apt.status) ? (
                  <div className="flex shrink-0 items-center">
                    <span className="text-xs text-muted-foreground">
                      Pass issued once paid
                    </span>
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    );
  }

  const displayName = profile?.full_name?.trim() || email;

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-border bg-card p-5 sm:flex-row sm:items-center">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-primary">
            Account &amp; Bookings
          </p>
          <h1 className="mt-0.5 text-2xl font-semibold tracking-tight text-foreground">
            Welcome back, {displayName}
          </h1>
          <p className="text-sm text-muted-foreground">
            Track your appointments, access booking passes, and manage your
            profile.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" asChild>
            <Link href="/#directory">Browse Businesses</Link>
          </Button>
          <Button size="sm" asChild>
            <Link href="/onboarding">Register Business</Link>
          </Button>
        </div>
      </div>

      {errorNotice === "admin_forbidden" && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Access denied: Platform administrator privileges are required to view
            the admin console.
          </span>
        </div>
      )}

      {!isEmailVerified && (
        <div
          role="status"
          className="flex flex-col justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200 sm:flex-row sm:items-center"
        >
          <div>
            <p className="font-medium">Verify your email address</p>
            <p className="opacity-85">
              Email verification is required before registering a new business.
            </p>
            {resendState && <p className="mt-1 font-medium">{resendState}</p>}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleResendVerification}
            disabled={isResending}
          >
            {isResending ? "Sending..." : "Resend verification"}
          </Button>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card className="border-border bg-card">
            <CardHeader>
              <CardTitle className="text-lg font-semibold">
                My Appointments
              </CardTitle>
              <CardDescription>
                Appointments you have booked as a customer. All times show the
                provider&apos;s local timezone.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Tabs defaultValue="upcoming" className="space-y-4">
                <TabsList className="w-full justify-start overflow-x-auto sm:w-auto">
                  <TabsTrigger value="upcoming">
                    Upcoming ({upcomingAppointments.length})
                  </TabsTrigger>
                  {pendingPaymentAppointments.length > 0 && (
                    <TabsTrigger value="pending_payment">
                      Awaiting Payment ({pendingPaymentAppointments.length})
                    </TabsTrigger>
                  )}
                  <TabsTrigger value="past">
                    Past ({pastAppointments.length})
                  </TabsTrigger>
                  <TabsTrigger value="cancelled">
                    Cancelled ({cancelledAppointments.length})
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="upcoming">
                  {renderAppointmentList(
                    upcomingAppointments,
                    "No upcoming appointments",
                    "Schedule an appointment with any verified business to see it here.",
                  )}
                </TabsContent>
                {pendingPaymentAppointments.length > 0 && (
                  <TabsContent value="pending_payment">
                    {renderAppointmentList(
                      pendingPaymentAppointments,
                      "No appointments awaiting payment",
                      "Pending checkout reservations will appear here until payment completes.",
                    )}
                  </TabsContent>
                )}
                <TabsContent value="past">
                  {renderAppointmentList(
                    pastAppointments,
                    "No past appointments yet",
                    "Completed and past visits will appear here.",
                  )}
                </TabsContent>
                <TabsContent value="cancelled">
                  {renderAppointmentList(
                    cancelledAppointments,
                    "No cancelled appointments",
                    "Cancelled or declined bookings will appear here.",
                  )}
                </TabsContent>
              </Tabs>
            </CardContent>
          </Card>

          <Card className="border-border bg-card">
            <CardHeader>
              <CardTitle className="text-lg font-semibold">
                Profile Settings
              </CardTitle>
              <CardDescription>
                Manage your personal details and notification preferences.
              </CardDescription>
            </CardHeader>

            <form onSubmit={handleSubmit(onSubmit)} noValidate>
              <CardContent className="space-y-4">
                {saveError && (
                  <div
                    role="alert"
                    className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                  >
                    {saveError}
                  </div>
                )}
                {saveSuccess && (
                  <p
                    role="status"
                    className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    {saveSuccess}
                  </p>
                )}

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="profile-name">Full name</Label>
                    <Input
                      id="profile-name"
                      type="text"
                      autoComplete="name"
                      {...register("fullName")}
                    />
                    {errors.fullName && (
                      <p className="text-xs text-destructive">
                        {errors.fullName.message}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="profile-email">Email</Label>
                    <Input
                      id="profile-email"
                      type="email"
                      value={email}
                      disabled
                      className="bg-muted/60"
                    />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="profile-phone">Phone (optional)</Label>
                    <Input
                      id="profile-phone"
                      type="tel"
                      autoComplete="tel"
                      placeholder="+1 555 010 2000"
                      {...register("phone")}
                    />
                    {errors.phone && (
                      <p className="text-xs text-destructive">
                        {errors.phone.message}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="profile-timezone">Preferred timezone</Label>
                    <select
                      id="profile-timezone"
                      className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      {...register("preferredTimezone")}
                    >
                      {timezones.map((tz) => (
                        <option key={tz} value={tz}>
                          {tz}
                        </option>
                      ))}
                    </select>
                    {errors.preferredTimezone && (
                      <p className="text-xs text-destructive">
                        {errors.preferredTimezone.message}
                      </p>
                    )}
                  </div>
                </div>

                <label className="flex items-start gap-2.5 pt-1 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                    {...register("emailRemindersEnabled")}
                  />
                  <span>
                    <span className="font-medium text-foreground">
                      Receive appointment reminder emails
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      Transactional booking confirmations and queue alerts remain
                      enabled.
                    </span>
                  </span>
                </label>
              </CardContent>

              <CardFooter className="border-t border-border pt-4">
                <Button type="submit" disabled={isSubmitting}>
                  {isSubmitting ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Saving...
                    </>
                  ) : (
                    "Save changes"
                  )}
                </Button>
              </CardFooter>
            </form>
          </Card>
        </div>

        <div className="space-y-6">
          {isPlatformAdmin && (
            <Card className="border-primary/30 bg-accent/40">
              <CardHeader className="pb-3">
                <div className="flex items-center gap-2 text-primary">
                  <Shield className="h-4 w-4" aria-hidden="true" />
                  <CardTitle className="text-base font-semibold">
                    Platform Administration
                  </CardTitle>
                </div>
                <CardDescription>
                  Review business registrations, categories, and audit logs.
                </CardDescription>
              </CardHeader>
              <CardFooter>
                <Button className="w-full" asChild>
                  <Link href="/admin">Open Admin Console</Link>
                </Button>
              </CardFooter>
            </Card>
          )}

          <Card className="border-border bg-card">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base font-semibold">
                <Building2 className="h-4 w-4 text-primary" />
                My Businesses
              </CardTitle>
              <CardDescription>
                Businesses you own or belong to as staff.
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-3">
              {memberships.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  You have not registered or joined any business yet.
                </p>
              ) : (
                <ul className="space-y-2.5">
                  {memberships.map((m) => {
                    const biz = m.business;
                    if (!biz) return null;
                    const statusBadge = BUSINESS_STATUS_BADGE[biz.status];
                    return (
                      <li
                        key={m.id}
                        className="rounded-xl border border-border bg-background/60 p-3.5 text-sm"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="font-semibold text-foreground">
                              {biz.name}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              Role:{" "}
                              <span className="capitalize">{m.role}</span> · /b/
                              {biz.slug}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge
                              variant="outline"
                              className={statusBadge.className}
                            >
                              {statusBadge.label}
                            </Badge>
                            {biz.status === "active" && (
                              <Badge
                                variant="outline"
                                className={
                                  biz.is_published
                                    ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
                                    : "border-border bg-muted text-muted-foreground"
                                }
                              >
                                {biz.is_published ? "Live" : "Unpublished"}
                              </Badge>
                            )}
                          </div>
                        </div>

                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <Button variant="outline" size="xs" asChild>
                            <Link href={`/dashboard/${biz.id}`}>
                              Open Dashboard
                            </Link>
                          </Button>
                          {biz.status === "active" && biz.is_published ? (
                            <Button variant="ghost" size="xs" asChild>
                              <Link href={`/b/${biz.slug}`}>
                                Public page
                                <ExternalLink className="ml-1 h-3 w-3" />
                              </Link>
                            </Button>
                          ) : biz.status === "active" && m.role === "owner" ? (
                            <Button variant="ghost" size="xs" asChild>
                              <Link href={`/dashboard/${biz.id}/settings`}>
                                Publish settings
                              </Link>
                            </Button>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>

            <CardFooter className="border-t border-border pt-4">
              <Button variant="outline" className="w-full" asChild>
                <Link href="/onboarding">Register a Business</Link>
              </Button>
            </CardFooter>
          </Card>
        </div>
      </div>
    </div>
  );
}
