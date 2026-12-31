import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { CalendarCheck2, MapPin, Phone } from "lucide-react";
import { SiteFooter } from "@/components/layout/site-footer";
import { SiteHeader } from "@/components/layout/site-header";
import { CopyCodeButton } from "@/components/storefront/copy-code-button";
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
import { isValidBookingPassToken } from "@/lib/bookings/pass-rate-limit";
import {
  getAppointmentStatusBadge,
  isPendingPaymentStatus,
} from "@/lib/constants/business";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ checkinToken: string }>;
}): Promise<Metadata> {
  const { checkinToken } = await params;
  if (!isValidBookingPassToken(checkinToken)) {
    notFound();
  }
  return {
    title: "Booking Pass",
    robots: {
      index: false,
      follow: false,
    },
  };
}

function formatDateTime(iso: string, timeZone: string): string {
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

async function BookingPassContent({
  params,
}: {
  params: Promise<{ checkinToken: string }>;
}) {
  await connection();

  const { checkinToken } = await params;
  if (!isValidBookingPassToken(checkinToken)) {
    notFound();
  }

  const admin = createSupabaseAdminClient();
  const { data: apt, error: aptError } = await admin
    .from("appointments")
    .select(
      "business_id, booking_code, status, service_name_snapshot, price_snapshot, currency_snapshot, start_at, end_at, customer_name, notes, cancellation_reason",
    )
    .eq("checkin_token", checkinToken)
    .maybeSingle();

  if (aptError || !apt || isPendingPaymentStatus(apt.status)) {
    notFound();
  }

  const { data: business } = await admin
    .from("businesses")
    .select("name, slug, timezone, address_line1, city, state, phone")
    .eq("id", apt.business_id)
    .maybeSingle();

  const statusBadge = getAppointmentStatusBadge(apt.status);
  const tz = business?.timezone ?? "UTC";
  const address = [business?.address_line1, business?.city, business?.state]
    .filter(Boolean)
    .join(", ");

  return (
    <Card className="mx-auto max-w-xl border-border bg-card">
      <CardHeader className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-primary">
            <CalendarCheck2 className="h-5 w-5" aria-hidden="true" />
            <CardTitle className="text-xl font-semibold">
              Appointment Pass
            </CardTitle>
          </div>
          <Badge variant="outline" className={statusBadge.className}>
            {statusBadge.label}
          </Badge>
        </div>
        <CardDescription>
          {business ? business.name : "Slotwise Business"}
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/20 bg-accent px-4 py-3.5">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Reference Number
            </p>
            <p className="mt-0.5 font-mono text-2xl font-semibold tracking-tight text-primary tabular-nums">
              {apt.booking_code}
            </p>
          </div>
          <CopyCodeButton code={apt.booking_code} />
        </div>

        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted-foreground">Service</dt>
            <dd className="font-medium text-foreground">
              {apt.service_name_snapshot}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Customer</dt>
            <dd className="font-medium text-foreground">{apt.customer_name}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-xs text-muted-foreground">
              Scheduled Time ({tz})
            </dt>
            <dd className="font-medium text-foreground">
              {formatDateTime(apt.start_at, tz)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Price</dt>
            <dd className="text-foreground">
              {Number(apt.price_snapshot) > 0
                ? `${Number(apt.price_snapshot).toFixed(2)} ${apt.currency_snapshot}`
                : "Free"}
            </dd>
          </div>
          {apt.notes && (
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted-foreground">Notes</dt>
              <dd className="text-foreground">{apt.notes}</dd>
            </div>
          )}
          {apt.cancellation_reason && (
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted-foreground">
                Cancellation Reason
              </dt>
              <dd className="text-destructive">{apt.cancellation_reason}</dd>
            </div>
          )}
        </dl>

        {(address || business?.phone) && (
          <div className="space-y-1.5 border-t border-border pt-3 text-xs text-muted-foreground">
            {address && (
              <p className="flex items-center gap-1.5">
                <MapPin className="h-3.5 w-3.5 text-primary" />
                {address}
              </p>
            )}
            {business?.phone && (
              <p className="flex items-center gap-1.5">
                <Phone className="h-3.5 w-3.5 text-primary" />
                {business.phone}
              </p>
            )}
          </div>
        )}
      </CardContent>

      <CardFooter className="flex flex-wrap gap-3 border-t border-border pt-4">
        {business?.slug && (
          <Button variant="outline" size="sm" asChild>
            <Link href={`/b/${business.slug}`}>Back to Storefront</Link>
          </Button>
        )}
        <Button variant="ghost" size="sm" asChild>
          <Link href="/">Slotwise Home</Link>
        </Button>
      </CardFooter>
    </Card>
  );
}

export default function BookingPassPage({
  params,
}: {
  params: Promise<{ checkinToken: string }>;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <SiteHeader />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
        <Suspense
          fallback={
            <div className="mx-auto h-72 max-w-xl animate-pulse rounded-lg border border-border bg-card" />
          }
        >
          <BookingPassContent params={params} />
        </Suspense>
      </main>
      <SiteFooter />
    </div>
  );
}
