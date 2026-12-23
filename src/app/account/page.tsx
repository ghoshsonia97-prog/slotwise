import type { Metadata } from "next";
import { Suspense } from "react";
import { AccountDashboard } from "@/components/account/account-dashboard";
import { SiteHeader } from "@/components/layout/site-header";
import { requireAuthenticatedPage } from "@/lib/auth/guards";
import {
  isVisibleCustomerAppointment,
  runWithPaymentColumnsFallback,
} from "@/lib/bookings/visibility";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Account",
};

const ACCOUNT_APT_BASE_COLS =
  "id, business_id, booking_code, checkin_token, service_name_snapshot, price_snapshot, currency_snapshot, start_at, end_at, status, notes, cancellation_reason";

async function AccountContent({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const [ctx, params, supabase] = await Promise.all([
    requireAuthenticatedPage("/account"),
    searchParams,
    createSupabaseServerClient(),
  ]);

  const nowIso = new Date().toISOString();

  const { data: rawAppointments } = await runWithPaymentColumnsFallback(
    () =>
      supabase
        .from("appointments")
        .select(`${ACCOUNT_APT_BASE_COLS}, payment_required` as "*")
        .eq("customer_id", ctx.user.id)
        .order("start_at", { ascending: false })
        .limit(40),
    () =>
      supabase
        .from("appointments")
        .select(ACCOUNT_APT_BASE_COLS)
        .eq("customer_id", ctx.user.id)
        .order("start_at", { ascending: false })
        .limit(40),
  );

  const visibleRawAppointments = ((rawAppointments ?? []) as Array<
    NonNullable<typeof rawAppointments>[number] & {
      payment_required?: boolean | null;
    }
  >).filter((apt) => isVisibleCustomerAppointment(apt));

  const businessIds = Array.from(
    new Set(visibleRawAppointments.map((apt) => apt.business_id)),
  );

  let appointmentBusinesses: Array<{
    id: string;
    name: string;
    slug: string;
    timezone: string;
    status: string;
    is_published?: boolean;
  }> = [];

  if (businessIds.length > 0) {
    // Scoped strictly to businessIds from the customer's own appointments so
    // unpublished or suspended businesses still render accurate names and timezones.
    const admin = createSupabaseAdminClient();
    const initialRes = await admin
      .from("businesses")
      .select("id, name, slug, timezone, status, is_published")
      .in("id", businessIds);

    if (initialRes.error?.code === "42703") {
      const fallbackRes = await admin
        .from("businesses")
        .select("id, name, slug, timezone, status")
        .in("id", businessIds);
      appointmentBusinesses = (fallbackRes.data ?? []) as typeof appointmentBusinesses;
    } else {
      appointmentBusinesses = (initialRes.data ?? []) as typeof appointmentBusinesses;
    }
  }

  const businessById = new Map(
    appointmentBusinesses.map((b) => [
      b.id,
      {
        name: b.name,
        slug: b.slug,
        timezone: b.timezone,
        isPublic:
          b.status === "active" &&
          (b.is_published === undefined ? true : Boolean(b.is_published)),
      },
    ]),
  );

  const appointments = visibleRawAppointments.map((apt) => ({
    id: apt.id,
    booking_code: apt.booking_code,
    checkin_token: (apt.checkin_token as string | null) ?? null,
    service_name_snapshot: apt.service_name_snapshot,
    price_snapshot: apt.price_snapshot,
    currency_snapshot: apt.currency_snapshot,
    start_at: apt.start_at,
    end_at: apt.end_at,
    status: apt.status,
    notes: apt.notes,
    cancellation_reason: apt.cancellation_reason,
    business: businessById.get(apt.business_id) ?? null,
  }));

  return (
    <AccountDashboard
      email={ctx.user.email ?? ""}
      isEmailVerified={ctx.isEmailVerified}
      isPlatformAdmin={ctx.isPlatformAdmin}
      profile={ctx.profile}
      memberships={ctx.memberships}
      appointments={appointments}
      nowIso={nowIso}
      errorNotice={params.error}
    />
  );
}

export default function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <SiteHeader />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
        <Suspense
          fallback={
            <div className="space-y-6">
              <div className="h-24 w-full animate-pulse rounded-xl border border-border bg-card" />
              <div className="h-72 w-full animate-pulse rounded-xl border border-border bg-card" />
            </div>
          }
        >
          <AccountContent searchParams={searchParams} />
        </Suspense>
      </main>
    </div>
  );
}
