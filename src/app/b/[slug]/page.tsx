import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SiteFooter } from "@/components/layout/site-footer";
import { SiteHeader } from "@/components/layout/site-header";
import { StorefrontView } from "@/components/storefront/storefront-view";
import {
  addDaysToIsoDate,
  getLocalIsoDate,
} from "@/lib/domain/availability";
import { getStorefrontOnlinePaymentConfig } from "@/lib/payments/storefront-config";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const supabase = await createSupabaseServerClient();

  const { data: business } = await supabase
    .from("public_businesses")
    .select("name, description, city, state, logo_url, cover_image_url")
    .eq("slug", slug)
    .maybeSingle();

  if (!business) {
    notFound();
  }

  const location = [business.city, business.state].filter(Boolean).join(", ");
  const description =
    business.description ??
    `Book appointments online with ${business.name}${location ? ` in ${location}` : ""} on Slotwise.`;
  const ogImage = business.cover_image_url ?? business.logo_url;

  return {
    title: business.name,
    description,
    openGraph: {
      title: `${business.name} | Slotwise`,
      description,
      ...(ogImage ? { images: [{ url: ogImage }] } : {}),
    },
  };
}

async function StorefrontContent({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const supabase = await createSupabaseServerClient();

  // Queries public_businesses view (which strictly filters status = 'active')
  const { data: business } = await supabase
    .from("public_businesses")
    .select("*")
    .eq("slug", slug)
    .maybeSingle();

  if (!business || !business.id || !business.name || !business.slug || !business.timezone) {
    notFound();
  }

  const todayDate = getLocalIsoDate(business.timezone);
  const maxDate = addDaysToIsoDate(
    todayDate,
    business.max_booking_advance_days ?? 60,
  );

  const [
    hoursRes,
    closuresRes,
    servicesRes,
    staffRes,
    categoryRes,
    userRes,
    onlinePaymentConfig,
  ] = await Promise.all([
      supabase
        .from("business_hours")
        .select("day_of_week, is_closed, open_time, close_time")
        .eq("business_id", business.id)
        .order("day_of_week", { ascending: true }),
      supabase
        .from("business_closures")
        .select("id, closure_date, reason")
        .eq("business_id", business.id)
        .gte("closure_date", todayDate)
        .order("closure_date", { ascending: true })
        .limit(10),
      supabase
        .from("services")
        .select(
          "id, name, description, duration_minutes, price, currency, mode",
        )
        .eq("business_id", business.id)
        .eq("is_active", true)
        .order("sort_order", { ascending: true })
        .order("created_at", { ascending: true }),
      supabase
        .from("public_business_staff")
        .select("id, display_name, job_title")
        .eq("business_id", business.id),
      business.category_id
        ? supabase
            .from("categories")
            .select("name, slug")
            .eq("id", business.category_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      supabase.auth.getUser(),
      getStorefrontOnlinePaymentConfig(business.id),
    ]);

  const user = userRes.data?.user ?? null;
  let defaultProfile: { full_name: string; phone: string | null } | null = null;
  if (user) {
    const { data: prof } = await supabase
      .from("profiles")
      .select("full_name, phone")
      .eq("id", user.id)
      .maybeSingle();
    defaultProfile = prof ?? null;
  }

  return (
    <StorefrontView
      business={{
        id: business.id,
        name: business.name,
        slug: business.slug,
        description: business.description,
        phone: business.phone,
        email: business.email,
        address_line1: business.address_line1,
        city: business.city,
        state: business.state,
        postal_code: business.postal_code,
        country: business.country,
        timezone: business.timezone,
        logo_url: business.logo_url,
        cover_image_url: business.cover_image_url,
        brand_color: business.brand_color ?? null,
        storefront_tagline: business.storefront_tagline ?? null,
        storefront_layout: business.storefront_layout ?? "classic",
        max_booking_advance_days: business.max_booking_advance_days ?? 60,
        require_account_for_booking: Boolean(business.require_account_for_booking),
        auto_confirm_bookings: business.auto_confirm_bookings ?? true,
      }}
      category={categoryRes.data ?? null}
      hours={hoursRes.data ?? []}
      closures={closuresRes.data ?? []}
      services={servicesRes.data ?? []}
      staff={(staffRes.data ?? []).filter(
        (s): s is { id: string; display_name: string; job_title: string | null } =>
          Boolean(s.id && s.display_name),
      )}
      minDate={todayDate}
      maxDate={maxDate}
      isSignedIn={Boolean(user)}
      onlinePaymentConfig={onlinePaymentConfig}
      defaultCustomer={{
        name: defaultProfile?.full_name ?? "",
        email: user?.email ?? "",
        phone: defaultProfile?.phone ?? "",
      }}
    />
  );
}

export default function BusinessStorefrontPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <SiteHeader />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
        <Suspense
          fallback={
            <div className="space-y-6">
              <div className="h-56 w-full animate-pulse rounded-lg border border-border bg-card" />
              <div className="grid gap-6 lg:grid-cols-5">
                <div className="h-80 animate-pulse rounded-lg border border-border bg-card lg:col-span-2" />
                <div className="h-96 animate-pulse rounded-lg border border-border bg-card lg:col-span-3" />
              </div>
            </div>
          }
        >
          <StorefrontContent params={params} />
        </Suspense>
      </main>
      <SiteFooter />
    </div>
  );
}
