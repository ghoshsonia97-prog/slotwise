"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  BadgeCheck,
  CalendarOff,
  Check,
  Clock,
  Globe,
  Mail,
  MapPin,
  Phone,
} from "lucide-react";
import { BookingWidget } from "@/components/storefront/booking-widget";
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
import { DAY_NAMES, SERVICE_MODE_LABELS } from "@/lib/constants/business";
import { getCategoryBookingConfig } from "@/lib/constants/categories";
import type { OnlinePaymentAvailabilityConfig } from "@/lib/payments/razorpay-checkout-client";
import type { Tables } from "@/types/database";

interface StorefrontViewProps {
  business: {
    id: string;
    name: string;
    slug: string;
    description: string | null;
    phone: string | null;
    email: string | null;
    address_line1: string | null;
    city: string | null;
    state: string | null;
    postal_code: string | null;
    country: string | null;
    timezone: string;
    logo_url: string | null;
    cover_image_url: string | null;
    brand_color?: string | null;
    storefront_tagline?: string | null;
    storefront_layout?: "classic" | "compact";
    max_booking_advance_days: number;
    require_account_for_booking: boolean;
    auto_confirm_bookings: boolean;
  };
  category: { name: string; slug: string } | null;
  hours: Array<
    Pick<
      Tables<"business_hours">,
      "day_of_week" | "is_closed" | "open_time" | "close_time"
    >
  >;
  closures: Array<
    Pick<Tables<"business_closures">, "id" | "closure_date" | "reason">
  >;
  services: Array<
    Pick<
      Tables<"services">,
      | "id"
      | "name"
      | "description"
      | "duration_minutes"
      | "price"
      | "currency"
      | "mode"
    >
  >;
  staff: Array<{ id: string; display_name: string; job_title: string | null }>;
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

export function StorefrontView({
  business,
  category,
  hours,
  closures,
  services,
  staff,
  minDate,
  maxDate,
  isSignedIn,
  onlinePaymentConfig,
  defaultCustomer,
}: StorefrontViewProps) {
  const firstBookable = services.find((s) => s.mode !== "queue_only") ?? null;
  const [selectedServiceId, setSelectedServiceId] = useState<string>(
    firstBookable?.id ?? "",
  );

  const categoryConfig = getCategoryBookingConfig(category?.slug);
  const addressParts = [
    business.address_line1,
    business.city,
    business.state,
    business.postal_code,
    business.country,
  ].filter(Boolean);

  const initials = business.name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

  function handleSelectServiceForBooking(serviceId: string) {
    setSelectedServiceId(serviceId);
    const el = document.getElementById("book-appointment");
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  const safeBrandColor =
    business.brand_color && /^#[0-9A-Fa-f]{6}$/.test(business.brand_color)
      ? business.brand_color
      : null;

  const brandForeground = (() => {
    if (!safeBrandColor) return null;
    const r = Number.parseInt(safeBrandColor.slice(1, 3), 16) / 255;
    const g = Number.parseInt(safeBrandColor.slice(3, 5), 16) / 255;
    const b = Number.parseInt(safeBrandColor.slice(5, 7), 16) / 255;
    const toLinear = (c: number) =>
      c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    const lum =
      0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    return lum > 0.42 ? "#111827" : "#FFFFFF";
  })();

  const isCompactLayout = business.storefront_layout === "compact";

  return (
    <div
      className="space-y-8"
      style={
        safeBrandColor
          ? ({
              "--brand-accent": safeBrandColor,
              "--primary": safeBrandColor,
              ...(brandForeground
                ? { "--primary-foreground": brandForeground }
                : {}),
              "--ring": safeBrandColor,
            } as React.CSSProperties)
          : undefined
      }
    >
      <div>
        <Link
          href="/#directory"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Verified Directory
        </Link>
      </div>

      {/* Storefront Hero Card */}
      <Card className="overflow-hidden border-border bg-card pt-0 shadow-xs">
        {business.cover_image_url ? (
          <div className="h-48 w-full border-b border-border bg-muted sm:h-60">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={business.cover_image_url}
              alt={`${business.name} cover`}
              className="h-full w-full object-cover"
            />
          </div>
        ) : (
          <div
            className={`flex w-full items-end justify-between border-b border-border bg-accent/60 px-6 pb-3 ${
              isCompactLayout ? "h-20" : "h-28"
            }`}
            style={
              safeBrandColor
                ? { backgroundColor: `${safeBrandColor}14` }
                : undefined
            }
          >
            <span className="text-xs font-medium uppercase tracking-wider text-accent-foreground/75">
              {business.storefront_tagline ||
                category?.name ||
                "Slotwise Storefront"}
            </span>
          </div>
        )}

        <CardHeader className="space-y-4 pt-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex items-start gap-4">
              {business.logo_url ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={business.logo_url}
                  alt={`${business.name} logo`}
                  className="h-16 w-16 shrink-0 rounded-xl border border-border bg-background object-cover shadow-xs"
                />
              ) : (
                <div
                  aria-hidden="true"
                  className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl border border-primary/20 bg-primary text-lg font-semibold text-primary-foreground shadow-xs"
                >
                  {initials || "SW"}
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
                    {business.name}
                  </h1>
                  <Badge
                    variant="outline"
                    className="border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                  >
                    <BadgeCheck className="mr-1 h-3 w-3" />
                    Verified
                  </Badge>
                  {category && (
                    <Badge
                      variant="outline"
                      className="border-primary/20 bg-accent text-accent-foreground"
                    >
                      {category.name}
                    </Badge>
                  )}
                </div>
                {business.storefront_tagline && (
                  <p className="text-sm font-medium text-primary">
                    {business.storefront_tagline}
                  </p>
                )}
                {business.description && (
                  <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground sm:text-base">
                    {business.description}
                  </p>
                )}
              </div>
            </div>

            {firstBookable && (
              <Button
                type="button"
                className="shrink-0"
                onClick={() =>
                  handleSelectServiceForBooking(
                    selectedServiceId || firstBookable.id,
                  )
                }
              >
                {categoryConfig.bookingCtaLabel}
              </Button>
            )}
          </div>
        </CardHeader>

        <CardContent className="grid gap-4 border-t border-border pt-4 text-sm text-muted-foreground sm:grid-cols-2 lg:grid-cols-4">
          {addressParts.length > 0 && (
            <div className="flex items-start gap-2">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <span>{addressParts.join(", ")}</span>
            </div>
          )}
          {business.phone && (
            <div className="flex items-center gap-2">
              <Phone className="h-4 w-4 shrink-0 text-primary" />
              <a
                href={`tel:${business.phone}`}
                className="transition-colors hover:text-foreground"
              >
                {business.phone}
              </a>
            </div>
          )}
          {business.email && (
            <div className="flex items-center gap-2">
              <Mail className="h-4 w-4 shrink-0 text-primary" />
              <a
                href={`mailto:${business.email}`}
                className="truncate transition-colors hover:text-foreground"
              >
                {business.email}
              </a>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 shrink-0 text-primary" />
            <span>Timezone: {business.timezone}</span>
          </div>
        </CardContent>
      </Card>

      {/* Main Split: Services + Hours on Left, Booking Engine on Right */}
      <div className="grid gap-8 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-5">
          <Card className="border-border bg-card">
            <CardHeader>
              <CardTitle className="text-lg font-semibold">
                {categoryConfig.serviceSectionTitle}
              </CardTitle>
              <CardDescription>
                Select a service below to check open appointment slots.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {services.length === 0 ? (
                <EmptyState
                  icon={Clock}
                  title="No services published yet"
                  description="This business has not published customer-facing services yet."
                />
              ) : (
                <ul className="space-y-3">
                  {services.map((service) => {
                    const bookable = service.mode !== "queue_only";
                    const isActive = selectedServiceId === service.id;
                    return (
                      <li
                        key={service.id}
                        className={`rounded-xl border p-4 transition-colors ${
                          isActive
                            ? "border-primary bg-accent/40"
                            : "border-border bg-background/60 hover:border-primary/30"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="space-y-1">
                            <p className="font-semibold text-foreground">
                              {service.name}
                            </p>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              <span className="tabular-nums">
                                {service.duration_minutes} min
                              </span>
                              <span>·</span>
                              <span>{SERVICE_MODE_LABELS[service.mode]}</span>
                            </div>
                          </div>
                          <span className="shrink-0 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-semibold text-foreground tabular-nums">
                            {Number(service.price) > 0
                              ? `${Number(service.price).toFixed(2)} ${service.currency}`
                              : "Free"}
                          </span>
                        </div>
                        {service.description && (
                          <p className="mt-2.5 text-xs leading-relaxed text-muted-foreground">
                            {service.description}
                          </p>
                        )}
                        {bookable && (
                          <div className="mt-3">
                            <Button
                              type="button"
                              size="sm"
                              variant={isActive ? "default" : "outline"}
                              onClick={() =>
                                handleSelectServiceForBooking(service.id)
                              }
                            >
                              {isActive && (
                                <Check className="mr-1.5 h-3.5 w-3.5" />
                              )}
                              {isActive
                                ? "Selected for Booking"
                                : "Select Service"}
                            </Button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card className="border-border bg-card">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg font-semibold">
                <Clock className="h-4 w-4 text-primary" />
                Operating Hours
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {hours.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Operating hours have not been configured yet.
                </p>
              ) : (
                <ul className="divide-y divide-border text-sm">
                  {hours.map((row) => (
                    <li
                      key={row.day_of_week}
                      className="flex items-center justify-between py-2"
                    >
                      <span className="font-medium text-foreground">
                        {DAY_NAMES[row.day_of_week]}
                      </span>
                      <span className="tabular-nums text-muted-foreground">
                        {row.is_closed
                          ? "Closed"
                          : `${row.open_time?.slice(0, 5)} – ${row.close_time?.slice(0, 5)}`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              {closures.length > 0 && (
                <div className="border-t border-border pt-3">
                  <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <CalendarOff className="h-3.5 w-3.5 text-primary" />
                    Upcoming Closed Dates
                  </p>
                  <ul className="space-y-1 text-xs text-muted-foreground">
                    {closures.map((c) => (
                      <li key={c.id}>
                        <span className="font-mono text-foreground">
                          {c.closure_date}
                        </span>
                        {c.reason ? ` — ${c.reason}` : ""}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="lg:col-span-7">
          <div className="lg:sticky lg:top-20">
            <BookingWidget
              business={business}
              services={services}
              staff={staff}
              categoryConfig={categoryConfig}
              selectedServiceId={selectedServiceId}
              onSelectServiceId={setSelectedServiceId}
              minDate={minDate}
              maxDate={maxDate}
              isSignedIn={isSignedIn}
              onlinePaymentConfig={onlinePaymentConfig}
              defaultCustomer={defaultCustomer}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
