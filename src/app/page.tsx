import Link from "next/link";
import { Suspense } from "react";
import {
  ArrowRight,
  BadgeCheck,
  Building2,
  CalendarCheck2,
  CheckCircle2,
  Clock,
  Globe,
  Layers,
  Lock,
  MapPin,
  Search,
  Sparkles,
  Users,
} from "lucide-react";
import { DirectorySearchBar } from "@/components/directory/directory-search-bar";
import { SiteFooter } from "@/components/layout/site-footer";
import { SiteHeader } from "@/components/layout/site-header";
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
import { createSupabaseServerClient } from "@/lib/supabase/server";

async function PublicDirectory({
  searchParams,
}: {
  searchParams: Promise<{ category?: string; q?: string }>;
}) {
  const [supabase, query] = await Promise.all([
    createSupabaseServerClient(),
    searchParams,
  ]);

  const [businessesRes, categoriesRes] = await Promise.all([
    supabase
      .from("public_businesses")
      .select(
        "id, name, slug, description, city, state, country, category_id, logo_url, cover_image_url, timezone",
      )
      .order("name", { ascending: true })
      .limit(60),
    supabase
      .from("categories")
      .select("id, name, slug")
      .eq("is_active", true)
      .order("sort_order", { ascending: true }),
  ]);

  const categories = categoriesRes.data ?? [];
  const categoryMap = new Map(categories.map((c) => [c.id, c]));
  const selectedCategorySlug = query.category ?? "";
  const searchTerm = (query.q ?? "").trim();
  const normalizedSearch = searchTerm.toLowerCase();

  const selectedCategory = categories.find(
    (c) => c.slug === selectedCategorySlug,
  );
  const allBusinesses = businessesRes.data ?? [];

  const filteredBusinesses = allBusinesses.filter((biz) => {
    if (selectedCategory && biz.category_id !== selectedCategory.id) {
      return false;
    }
    if (!normalizedSearch) return true;
    const catName = biz.category_id
      ? (categoryMap.get(biz.category_id)?.name ?? "")
      : "";
    const haystack = [
      biz.name,
      biz.description ?? "",
      biz.city ?? "",
      biz.state ?? "",
      biz.country ?? "",
      catName,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalizedSearch);
  });

  function buildFilterUrl(nextCategorySlug: string) {
    const params = new URLSearchParams();
    if (searchTerm) params.set("q", searchTerm);
    if (nextCategorySlug) params.set("category", nextCategorySlug);
    const qs = params.toString();
    return qs ? `/?${qs}#directory` : "/#directory";
  }

  return (
    <div className="space-y-8">
      <div className="space-y-4 rounded-xl border border-border bg-card p-4 shadow-xs sm:p-5">
        <DirectorySearchBar
          initialQuery={searchTerm}
          selectedCategorySlug={selectedCategorySlug}
        />

        {categories.length > 0 && (
          <div
            className="flex flex-wrap items-center gap-2 border-t border-border pt-3.5"
            aria-label="Filter businesses by category"
          >
            <Link
              href={buildFilterUrl("")}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                !selectedCategory
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
            >
              All Categories
            </Link>
            {categories.map((cat) => {
              const active = selectedCategory?.id === cat.id;
              return (
                <Link
                  key={cat.id}
                  href={buildFilterUrl(cat.slug)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                    active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  {cat.name}
                </Link>
              );
            })}
          </div>
        )}
      </div>

      {filteredBusinesses.length === 0 ? (
        <EmptyState
          icon={Search}
          title={
            selectedCategory || searchTerm
              ? "No verified businesses match your filters"
              : "No verified businesses listed yet"
          }
          description={
            selectedCategory || searchTerm
              ? "Try clearing your search term or switching to another category."
              : "Approved businesses appear here automatically once verified by a platform administrator."
          }
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {(selectedCategory || searchTerm) && (
                <Button variant="outline" size="sm" asChild>
                  <Link href="/#directory">Reset filters</Link>
                </Button>
              )}
              <Button variant="outline" size="sm" asChild>
                <Link href="/onboarding">Register your business</Link>
              </Button>
            </div>
          }
        />
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {filteredBusinesses.map((biz) => {
            const categoryName = biz.category_id
              ? categoryMap.get(biz.category_id)?.name
              : undefined;
            const location = [biz.city, biz.state, biz.country]
              .filter(Boolean)
              .join(", ");
            const initials = biz.name
              .split(/\s+/)
              .slice(0, 2)
              .map((w) => w[0]?.toUpperCase() ?? "")
              .join("");

            return (
              <Card
                key={biz.id}
                className="saas-card-hover flex flex-col justify-between overflow-hidden border-border bg-card pt-0 hover:border-primary/40 hover:shadow-md"
              >
                <div>
                  <div className="relative aspect-video w-full overflow-hidden border-b border-border bg-muted">
                    {biz.cover_image_url ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={biz.cover_image_url}
                        alt={`${biz.name} storefront cover`}
                        className="h-full w-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-between bg-accent/60 px-5">
                        <span className="text-xs font-medium uppercase tracking-wider text-accent-foreground/75">
                          {categoryName ?? "Verified Business"}
                        </span>
                        <Building2
                          className="h-7 w-7 text-primary/35"
                          aria-hidden="true"
                        />
                      </div>
                    )}
                  </div>

                  <CardHeader className="space-y-2.5 pt-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        {biz.logo_url ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={biz.logo_url}
                            alt={`${biz.name} logo`}
                            className="h-9 w-9 shrink-0 rounded-lg border border-border bg-background object-cover"
                            loading="lazy"
                          />
                        ) : (
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-accent text-xs font-semibold text-accent-foreground">
                            {initials || "SW"}
                          </span>
                        )}
                        <div>
                          <CardTitle className="text-base font-semibold leading-snug">
                            {biz.name}
                          </CardTitle>
                          <p className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                            <BadgeCheck className="h-3 w-3" aria-hidden="true" />
                            Verified
                          </p>
                        </div>
                      </div>

                      {categoryName && (
                        <Badge
                          variant="outline"
                          className="shrink-0 bg-accent text-accent-foreground border-primary/20"
                        >
                          {categoryName}
                        </Badge>
                      )}
                    </div>

                    {biz.description ? (
                      <CardDescription className="line-clamp-2 text-xs leading-relaxed">
                        {biz.description}
                      </CardDescription>
                    ) : (
                      <CardDescription className="text-xs italic">
                        Online appointment scheduling available.
                      </CardDescription>
                    )}
                  </CardHeader>

                  <CardContent className="space-y-1 pt-0 text-xs text-muted-foreground">
                    {location && (
                      <p className="flex items-center gap-1.5">
                        <MapPin className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                        <span className="truncate">{location}</span>
                      </p>
                    )}
                    <p className="flex items-center gap-1.5">
                      <Globe className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                      <span>{biz.timezone}</span>
                    </p>
                  </CardContent>
                </div>

                <CardFooter className="border-t border-border pt-3.5">
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full"
                    asChild
                  >
                    <Link href={`/b/${biz.slug}`}>
                      View storefront &amp; book
                      <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                    </Link>
                  </Button>
                </CardFooter>
              </Card>
            );
          })}
        </div>
      )}

      {categories.length > 0 && (
        <div className="space-y-4 pt-4">
          <div>
            <h3 className="text-base font-semibold tracking-tight text-foreground">
              Explore by Category
            </h3>
            <p className="text-xs text-muted-foreground">
              Tailored booking flows for every appointment-based business.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {categories.map((cat) => {
              const count = allBusinesses.filter(
                (b) => b.category_id === cat.id,
              ).length;
              return (
                <Link
                  key={cat.id}
                  href={`/?category=${encodeURIComponent(cat.slug)}#directory`}
                  className="saas-card-hover flex items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-sm transition-colors hover:border-primary/40 hover:bg-accent/30"
                >
                  <div>
                    <p className="font-medium text-foreground">{cat.name}</p>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {count} {count === 1 ? "business" : "businesses"}
                    </p>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground" />
                </Link>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export default function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ category?: string; q?: string }>;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <SiteHeader />

      <main className="flex-1">
        {/* Hero Section */}
        <section className="border-b border-border bg-card">
          <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
            <div className="max-w-3xl space-y-5">
              <Badge
                variant="outline"
                className="border-primary/25 bg-accent px-3 py-1 text-xs font-medium text-accent-foreground"
              >
                Verified Appointment &amp; Queue Platform
              </Badge>
              <h1 className="text-3xl font-semibold tracking-tight text-foreground sm:text-5xl sm:leading-[1.1]">
                Every appointment, beautifully organized.
              </h1>
              <p className="max-w-2xl text-base leading-relaxed text-muted-foreground sm:text-lg">
                The smarter way to discover services, manage bookings and grow
                your business. Built with real-time slot availability and
                multi-tenant isolation from the ground up.
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-2">
                <Button size="lg" asChild>
                  <Link href="#directory">
                    Explore Businesses
                    <ArrowRight className="ml-1.5 h-4 w-4" />
                  </Link>
                </Button>
                <Button variant="outline" size="lg" asChild>
                  <Link href="/onboarding">Register Your Business</Link>
                </Button>
                <Button variant="ghost" size="lg" asChild>
                  <Link href="/pricing">View Pricing</Link>
                </Button>
              </div>
            </div>
          </div>
        </section>

        {/* Business Directory & Search */}
        <section
          id="directory"
          aria-labelledby="directory-heading"
          className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16"
        >
          <div className="mb-6 flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
            <div>
              <h2
                id="directory-heading"
                className="text-2xl font-semibold tracking-tight text-foreground"
              >
                Featured Verified Businesses
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Every storefront below is administrator-verified before going
                live.
              </p>
            </div>
          </div>

          <Suspense
            fallback={
              <div className="space-y-4">
                <div className="h-24 w-full animate-pulse rounded-xl border border-border bg-card" />
                <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                  <div className="h-72 animate-pulse rounded-xl border border-border bg-card" />
                  <div className="h-72 animate-pulse rounded-xl border border-border bg-card" />
                  <div className="h-72 animate-pulse rounded-xl border border-border bg-card" />
                </div>
              </div>
            }
          >
            <PublicDirectory searchParams={searchParams} />
          </Suspense>
        </section>

        {/* How Slotwise Works */}
        <section className="border-y border-border bg-muted/40">
          <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16">
            <div className="mb-8 max-w-2xl">
              <h2 className="text-2xl font-semibold tracking-tight text-foreground">
                How Slotwise works
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Structured scheduling for customers and operational control for
                business teams.
              </p>
            </div>

            <div className="grid gap-5 md:grid-cols-3">
              {[
                {
                  step: "01",
                  title: "Discover verified storefronts",
                  desc: "Browse clinics, salons, restaurants, consultants, and fitness studios by category or location.",
                },
                {
                  step: "02",
                  title: "Select open, conflict-free slots",
                  desc: "Real-time availability respects operating hours, closures, service buffers, and timezones.",
                },
                {
                  step: "03",
                  title: "Confirm & manage seamlessly",
                  desc: "Customers receive a digital booking pass while owners manage requests and lifecycle updates.",
                },
              ].map((item) => (
                <Card key={item.step} className="border-border bg-card">
                  <CardHeader className="space-y-2">
                    <span className="font-mono text-xs font-semibold text-primary">
                      STEP {item.step}
                    </span>
                    <CardTitle className="text-base font-semibold">
                      {item.title}
                    </CardTitle>
                    <CardDescription className="text-sm leading-relaxed">
                      {item.desc}
                    </CardDescription>
                  </CardHeader>
                </Card>
              ))}
            </div>
          </div>
        </section>

        {/* Benefits Split: Customers vs Business Owners */}
        <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16">
          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="border-border bg-card">
              <CardHeader>
                <Badge
                  variant="outline"
                  className="w-fit border-primary/20 bg-accent text-accent-foreground"
                >
                  For Customers
                </Badge>
                <CardTitle className="mt-2 text-xl font-semibold">
                  Book with confidence
                </CardTitle>
                <CardDescription>
                  No account hoops when guest booking is enabled, and full
                  tracking when signed in.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-sm text-muted-foreground">
                {[
                  "View transparent pricing, service durations, and business hours upfront.",
                  "Pick exact time slots computed in the business’s local timezone.",
                  "Receive an instant booking reference number and bookmarkable pass.",
                  "Manage upcoming, past, and cancelled appointments in one account view.",
                ].map((point) => (
                  <p key={point} className="flex items-start gap-2.5">
                    <CheckCircle2
                      className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                      aria-hidden="true"
                    />
                    <span>{point}</span>
                  </p>
                ))}
              </CardContent>
            </Card>

            <Card className="border-border bg-card">
              <CardHeader>
                <Badge
                  variant="outline"
                  className="w-fit border-primary/20 bg-accent text-accent-foreground"
                >
                  For Business Owners
                </Badge>
                <CardTitle className="mt-2 text-xl font-semibold">
                  Run operations from one workspace
                </CardTitle>
                <CardDescription>
                  Manage multiple verified locations with strict tenant
                  isolation.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-sm text-muted-foreground">
                {[
                  "Dedicated storefront at /b/your-slug with custom logo and cover media.",
                  "Configure weekly hours, holiday closures, buffers, and auto-confirmation rules.",
                  "Accept or decline booking requests, check in guests, and mark visits complete.",
                  "Track daily, upcoming, completed, and cancelled appointment trends from live data.",
                ].map((point) => (
                  <p key={point} className="flex items-start gap-2.5">
                    <CheckCircle2
                      className="mt-0.5 h-4 w-4 shrink-0 text-primary"
                      aria-hidden="true"
                    />
                    <span>{point}</span>
                  </p>
                ))}
              </CardContent>
            </Card>
          </div>
        </section>

        {/* Platform Capabilities */}
        <section className="border-t border-border bg-muted/30">
          <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16">
            <div className="mb-8 max-w-2xl">
              <h2 className="text-2xl font-semibold tracking-tight text-foreground">
                Engineered for scheduling reliability
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Core architectural safeguards protecting every booking and
                tenant boundary.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {[
                {
                  icon: CalendarCheck2,
                  title: "Zero Double-Bookings",
                  desc: "Transactional RPCs and PostgreSQL GiST exclusion constraints reject simultaneous collisions.",
                },
                {
                  icon: Clock,
                  title: "Timezone & DST Accuracy",
                  desc: "IANA timezone calculations convert local business hours cleanly across daylight transitions.",
                },
                {
                  icon: Lock,
                  title: "Row-Level Security",
                  desc: "Strict PostgreSQL RLS ensures customers and owners only ever access authorized records.",
                },
                {
                  icon: Layers,
                  title: "Multi-Category Flows",
                  desc: "Adapts cleanly across clinics, salons, dining, fitness studios, and consulting desks.",
                },
              ].map((feat) => {
                const Icon = feat.icon;
                return (
                  <Card key={feat.title} className="border-border bg-card">
                    <CardHeader className="space-y-2">
                      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent text-primary">
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <CardTitle className="text-sm font-semibold">
                        {feat.title}
                      </CardTitle>
                      <CardDescription className="text-xs leading-relaxed">
                        {feat.desc}
                      </CardDescription>
                    </CardHeader>
                  </Card>
                );
              })}
            </div>
          </div>
        </section>

        {/* Final Conversion Section */}
        <section className="border-t border-border bg-card">
          <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 px-4 py-12 sm:flex-row sm:items-center sm:px-6 sm:py-14">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-primary">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Ready when you are
              </div>
              <h2 className="text-2xl font-semibold tracking-tight text-foreground">
                Launch your verified booking storefront
              </h2>
              <p className="max-w-xl text-sm text-muted-foreground">
                Create an account to register your business, configure services,
                and start accepting conflict-free appointments.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Button size="lg" asChild>
                <Link href="/auth/signup">Get started free</Link>
              </Button>
              <Button variant="outline" size="lg" asChild>
                <Link href="/dashboard">
                  <Users className="mr-1.5 h-4 w-4" />
                  Owner Workspace
                </Link>
              </Button>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
