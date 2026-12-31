import Link from "next/link";
import {
  ArrowRight,
  CalendarCheck2,
  CalendarClock,
  CalendarDays,
  CalendarX2,
  Clock,
  CreditCard,
  Globe,
  Inbox,
  Lock,
  Mail,
  MapPin,
  Phone,
  Settings,
  Sparkles,
  Wrench,
} from "lucide-react";
import {
  BookingActivityChart,
  type ActivityDayPoint,
} from "@/components/dashboard/booking-activity-chart";
import { EnhancedAnalyticsSection } from "@/components/dashboard/enhanced-analytics-section";
import { formatSubscriptionDate } from "@/lib/subscriptions/ui-helpers";
import type {
  BusinessEnhancedAnalytics,
  BusinessSubscriptionOverview,
} from "@/lib/subscriptions/types";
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
import {
  BUSINESS_STATUS_BADGE,
  DAY_NAMES,
  getAppointmentStatusBadge,
  type UIAppointmentStatus,
} from "@/lib/constants/business";
import type { Tables } from "@/types/database";

interface OverviewStats {
  totalAppointments: number;
  todayAppointments: number;
  upcomingAppointments: number;
  pendingAppointments: number;
  completedAppointments: number;
  cancelledAppointments: number;
  activeServices: number;
}

interface UpcomingAppointmentPreview {
  id: string;
  booking_code: string;
  customer_name: string;
  customer_email: string;
  service_name_snapshot: string;
  start_at: string;
  end_at: string;
  status: UIAppointmentStatus;
}

interface BusinessOverviewProps {
  business: Tables<"businesses">;
  categoryName: string | null;
  isOwner: boolean;
  analyticsLockedByPlan?: boolean;
  stats: OverviewStats;
  activityChart: ActivityDayPoint[];
  upcomingAppointments: UpcomingAppointmentPreview[];
  hours: Array<
    Pick<
      Tables<"business_hours">,
      "day_of_week" | "is_closed" | "open_time" | "close_time"
    >
  >;
  subscriptionOverview?: BusinessSubscriptionOverview;
  enhancedAnalytics?: BusinessEnhancedAnalytics;
}

function formatInTimezone(iso: string, timeZone: string): string {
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

export function BusinessOverview({
  business,
  categoryName,
  isOwner,
  analyticsLockedByPlan = false,
  stats,
  activityChart,
  upcomingAppointments,
  hours,
  subscriptionOverview,
  enhancedAnalytics,
}: BusinessOverviewProps) {
  const isVerified = business.status === "active";
  const statusInfo = BUSINESS_STATUS_BADGE[business.status];
  const openDaysCount = hours.filter((h) => !h.is_closed).length;

  const addressParts = [
    business.address_line1,
    business.city,
    business.state,
    business.postal_code,
    business.country,
  ].filter(Boolean);

  const statCards = [
    {
      label: "Today's Appointments",
      value: stats.todayAppointments,
      icon: CalendarClock,
      note: `Scheduled today (${business.timezone})`,
    },
    {
      label: "Upcoming",
      value: stats.upcomingAppointments,
      icon: CalendarDays,
      note: `${stats.totalAppointments} total all-time`,
    },
    {
      label: "Pending Requests",
      value: stats.pendingAppointments,
      icon: Inbox,
      note: "Awaiting confirmation",
    },
    {
      label: "Completed",
      value: stats.completedAppointments,
      icon: CalendarCheck2,
      note: "Finished visits",
    },
    {
      label: "Cancellations",
      value: stats.cancelledAppointments,
      icon: CalendarX2,
      note: "Cancelled bookings",
    },
  ];

  const quickActions = [
    {
      title: "Manage Appointments",
      description: `${stats.upcomingAppointments} upcoming · ${stats.pendingAppointments} pending`,
      href: `/dashboard/${business.id}/appointments`,
      icon: CalendarDays,
      requiresVerification: true,
    },
    {
      title: "Manage Services",
      description: `${stats.activeServices} active ${
        stats.activeServices === 1 ? "service" : "services"
      } configured`,
      href: `/dashboard/${business.id}/services`,
      icon: Wrench,
      requiresVerification: true,
    },
    {
      title: "Manage Availability",
      description: `${openDaysCount} of 7 days open weekly`,
      href: `/dashboard/${business.id}/availability`,
      icon: Clock,
      requiresVerification: true,
    },
    {
      title: "Business Settings",
      description: isOwner
        ? "Branding, profile, hours & policies"
        : "View business configuration",
      href: `/dashboard/${business.id}/settings`,
      icon: Settings,
      requiresVerification: false,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-primary">
            Business Overview
          </p>
          <h2 className="mt-0.5 text-2xl font-semibold tracking-tight text-foreground">
            Welcome back, {business.name}
          </h2>
          <p className="text-sm text-muted-foreground">
            Monitor daily schedule volume, pending booking requests, and
            storefront configuration.
          </p>
        </div>
        <Button size="sm" asChild>
          <Link href={`/dashboard/${business.id}/appointments`}>
            Open Appointments
            <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
          </Link>
        </Button>
      </div>

      {/* Subscription Overview Banner (Owner-only) */}
      {isOwner && subscriptionOverview && (
        <Card className="border-border bg-card">
          <CardContent className="flex flex-col justify-between gap-4 py-4 sm:flex-row sm:items-center">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-primary">
                  <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                  Plan: {subscriptionOverview.effectivePlan.name}
                </span>
                <Badge variant="outline" className="capitalize text-[11px]">
                  {subscriptionOverview.subscription?.status ?? "active"}
                </Badge>
                {subscriptionOverview.trialDaysRemaining !== null && (
                  <Badge className="bg-accent text-accent-foreground text-[11px]">
                    <Sparkles className="mr-1 h-3 w-3" />
                    {subscriptionOverview.trialDaysRemaining}d trial left
                  </Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Monthly bookings:{" "}
                <span className="font-medium text-foreground tabular-nums">
                  {subscriptionOverview.usage.monthlyAppointments}
                  {" / "}
                  {subscriptionOverview.entitlements.max_monthly_appointments ??
                    "Unlimited"}
                </span>
                {" · "}Active staff:{" "}
                <span className="font-medium text-foreground tabular-nums">
                  {subscriptionOverview.usage.activeStaffCount}
                  {" / "}
                  {subscriptionOverview.entitlements.max_staff_members ??
                    "Unlimited"}
                </span>
                {subscriptionOverview.subscription?.current_period_end && (
                  <>
                    {" · "}Cycle ends{" "}
                    {formatSubscriptionDate(
                      subscriptionOverview.subscription.current_period_end,
                      business.timezone,
                    )}
                  </>
                )}
              </p>
            </div>
            <Button variant="outline" size="sm" asChild className="shrink-0">
              <Link href={`/dashboard/${business.id}/billing`}>
                {subscriptionOverview.effectivePlan.slug === "starter"
                  ? "Upgrade / Manage Plan"
                  : "Manage Billing"}
                <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
              </Link>
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Real-Data KPI Row */}
      <section
        aria-label="Appointment statistics"
        className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5"
      >
        {statCards.map((card) => {
          const Icon = card.icon;
          return (
            <Card key={card.label} className="border-border bg-card">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardDescription className="text-xs font-medium text-muted-foreground">
                  {card.label}
                </CardDescription>
                <Icon className="h-4 w-4 text-primary" aria-hidden="true" />
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                  {card.value}
                </p>
                <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
                  {card.note}
                </p>
              </CardContent>
            </Card>
          );
        })}
      </section>

      {/* Activity Chart & Quick Actions */}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <BookingActivityChart
            data={activityChart}
            timezone={business.timezone}
          />
        </div>

        <Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="text-lg font-semibold">Quick Actions</CardTitle>
            <CardDescription>
              Jump directly to operational modules.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {quickActions.map((action) => {
              const Icon = action.icon;
              const locked = action.requiresVerification && !isVerified;
              return (
                <Link
                  key={action.href}
                  href={action.href}
                  className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background/70 p-3 transition-colors hover:border-primary/40 hover:bg-accent/40"
                >
                  <div className="flex items-start gap-2.5">
                    <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-accent text-primary">
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div>
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-medium text-foreground">
                          {action.title}
                        </p>
                        {locked && (
                          <Lock
                            className="h-3.5 w-3.5 text-amber-600"
                            aria-label="Requires verification"
                          />
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {action.description}
                      </p>
                    </div>
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </Link>
              );
            })}
          </CardContent>
        </Card>
      </div>

      {/* Enhanced Business Analytics (revenue metrics gated to Owners) */}
      {analyticsLockedByPlan ? (
        <Card className="border-border bg-card">
          <CardContent className="flex flex-col justify-between gap-3 py-5 sm:flex-row sm:items-center">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-foreground">
                Enhanced Booking &amp; Revenue Analytics
              </p>
              <p className="text-xs text-muted-foreground">
                6-month volume trends, repeat-customer metrics, and collected-revenue charts require a Professional or higher subscription plan.
              </p>
            </div>
            <Button variant="outline" size="sm" asChild className="shrink-0">
              <Link href={`/dashboard/${business.id}/billing`}>
                Upgrade in Billing
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        enhancedAnalytics && (
          <EnhancedAnalyticsSection analytics={enhancedAnalytics} isOwner={isOwner} />
        )
      )}

      {/* Upcoming Appointments & Business Profile Summary */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="border-border bg-card lg:col-span-2">
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="text-lg font-semibold">
                Upcoming Appointments
              </CardTitle>
              <CardDescription>
                Next scheduled visits for {business.name}.
              </CardDescription>
            </div>
            <Button variant="outline" size="sm" asChild>
              <Link href={`/dashboard/${business.id}/appointments`}>
                View all
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            {upcomingAppointments.length === 0 ? (
              <EmptyState
                icon={CalendarDays}
                title="No upcoming appointments yet"
                description={
                  isVerified
                    ? "Confirmed customer bookings will appear here automatically."
                    : "Once your business is verified and services are active, customer bookings will appear here."
                }
              />
            ) : (
              <ul className="divide-y divide-border">
                {upcomingAppointments.map((apt) => {
                  const aptBadge = getAppointmentStatusBadge(apt.status);
                  return (
                    <li
                      key={apt.id}
                      className="flex flex-col justify-between gap-2 py-3 sm:flex-row sm:items-center"
                    >
                      <div>
                        <p className="text-sm font-medium text-foreground">
                          {apt.customer_name} · {apt.service_name_snapshot}
                        </p>
                        <p className="text-xs text-muted-foreground tabular-nums">
                          <span className="font-mono">{apt.booking_code}</span>{" "}
                          · {formatInTimezone(apt.start_at, business.timezone)}
                        </p>
                      </div>
                      <Badge variant="outline" className={aptBadge.className}>
                        {aptBadge.label}
                      </Badge>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardHeader className="flex flex-row items-start justify-between gap-2">
            <div>
              <CardTitle className="text-lg font-semibold">
                Business Profile
              </CardTitle>
              <CardDescription>Public details &amp; hours</CardDescription>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <Badge variant="outline" className={statusInfo.className}>
                {statusInfo.label}
              </Badge>
              {business.status === "active" && (
                <Badge
                  variant="outline"
                  className={
                    business.is_published
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
                      : "border-border bg-muted text-muted-foreground"
                  }
                >
                  {business.is_published ? "Published" : "Unpublished"}
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div>
              <p className="font-semibold uppercase tracking-wider text-muted-foreground">
                Category
              </p>
              <p className="mt-0.5 text-sm text-foreground">
                {categoryName ?? "Uncategorized"}
              </p>
            </div>
            <div className="space-y-1.5 text-muted-foreground">
              <p className="flex items-center gap-1.5 text-foreground">
                <Globe className="h-3.5 w-3.5 text-primary" />
                {business.timezone}
              </p>
              <p className="flex items-center gap-1.5 text-foreground">
                <Mail className="h-3.5 w-3.5 text-primary" />
                {business.email ?? "No email set"}
              </p>
              <p className="flex items-center gap-1.5 text-foreground">
                <Phone className="h-3.5 w-3.5 text-primary" />
                {business.phone ?? "No phone set"}
              </p>
              <p className="flex items-start gap-1.5 text-foreground">
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                <span>
                  {addressParts.length > 0
                    ? addressParts.join(", ")
                    : "No address provided"}
                </span>
              </p>
            </div>

            {hours.length > 0 && (
              <div className="border-t border-border pt-3">
                <p className="mb-1.5 font-semibold uppercase tracking-wider text-muted-foreground">
                  Weekly Schedule
                </p>
                <ul className="space-y-1">
                  {hours.map((row) => (
                    <li
                      key={row.day_of_week}
                      className="flex items-center justify-between"
                    >
                      <span className="font-medium text-foreground">
                        {DAY_NAMES[row.day_of_week].slice(0, 3)}
                      </span>
                      <span className="tabular-nums text-muted-foreground">
                        {row.is_closed
                          ? "Closed"
                          : `${row.open_time?.slice(0, 5) ?? "--:--"} – ${row.close_time?.slice(0, 5) ?? "--:--"}`}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </CardContent>
          <CardFooter className="border-t border-border pt-4">
            <Button variant="outline" size="sm" className="w-full" asChild>
              <Link href={`/dashboard/${business.id}/settings`}>
                Edit Business Settings
              </Link>
            </Button>
          </CardFooter>
        </Card>
      </div>
    </div>
  );
}
