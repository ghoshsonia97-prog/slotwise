import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Plus,
} from "lucide-react";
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
import { requireAuthenticatedPage } from "@/lib/auth/guards";
import { BUSINESS_STATUS_BADGE } from "@/lib/constants/business";
import {
  normalizeBillingInterval,
  normalizePublicPlanSlug,
} from "@/lib/subscriptions/ui-helpers";

export const metadata: Metadata = {
  title: "Business Dashboard",
};

async function DashboardDirectoryContent({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    select?: string;
    plan?: string;
    interval?: string;
  }>;
}) {
  const [ctx, params] = await Promise.all([
    requireAuthenticatedPage("/dashboard"),
    searchParams,
  ]);

  const activeMemberships = ctx.memberships.filter(
    (m) => m.is_active && m.business !== null,
  );
  const selectedPlan = normalizePublicPlanSlug(params.plan);
  const selectedInterval = normalizeBillingInterval(params.interval);
  const billingSuffix = selectedPlan
    ? `/billing?plan=${selectedPlan}${selectedPlan !== "starter" ? `&interval=${selectedInterval}` : ""}`
    : "";

  if (
    activeMemberships.length === 1 &&
    !params.error &&
    params.select !== "1"
  ) {
    const singleMembership = activeMemberships[0];
    const targetPath =
      singleMembership.role === "owner"
        ? `/dashboard/${singleMembership.business_id}${billingSuffix}`
        : `/dashboard/${singleMembership.business_id}`;
    redirect(targetPath);
  }

  return (
    <div className="space-y-6">
      {params.error === "business_forbidden" && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Access denied: You do not belong to the requested business workspace.
          </span>
        </div>
      )}

      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Business Workspaces
          </h1>
          <p className="text-sm text-muted-foreground">
            Select a business you belong to or register a new storefront.
          </p>
        </div>
        <Button asChild>
          <Link href="/onboarding">
            <Plus className="mr-1.5 h-4 w-4" />
            Register Business
          </Link>
        </Button>
      </div>

      {activeMemberships.length === 0 ? (
        <EmptyState
          icon={Building2}
          title="No businesses registered yet"
          description="Register your business to manage services, operating hours, appointments, and your public booking profile."
          action={
            <Button asChild>
              <Link href="/onboarding">Register your first business</Link>
            </Button>
          }
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {activeMemberships.map((m) => {
            const biz = m.business!;
            const badge = BUSINESS_STATUS_BADGE[biz.status];
            return (
              <Card
                key={m.id}
                className="saas-card-hover flex flex-col justify-between border-border bg-card"
              >
                <CardHeader className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <CardTitle className="text-lg font-semibold">
                      {biz.name}
                    </CardTitle>
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className={badge.className}>
                        {badge.label}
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
                  <CardDescription className="space-y-1">
                    <span className="block font-mono text-xs">
                      /b/{biz.slug}
                    </span>
                    <span className="block text-xs capitalize">
                      Role: {m.role} · {biz.timezone}
                    </span>
                  </CardDescription>
                </CardHeader>
                <CardContent className="pt-0 text-xs text-muted-foreground">
                  {badge.description}
                </CardContent>
                <CardFooter className="border-t border-border pt-4">
                  <Button variant="outline" className="w-full" asChild>
                    <Link
                      href={
                        m.role === "owner"
                          ? `/dashboard/${biz.id}${billingSuffix}`
                          : `/dashboard/${biz.id}`
                      }
                    >
                      {m.role === "owner" && selectedPlan
                        ? "Continue to Billing & Plan"
                        : "Open Dashboard"}
                      <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                    </Link>
                  </Button>
                </CardFooter>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function DashboardIndexPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    select?: string;
    plan?: string;
    interval?: string;
  }>;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <SiteHeader />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
        <Suspense
          fallback={
            <div className="h-72 w-full animate-pulse rounded-xl border border-border bg-card" />
          }
        >
          <DashboardDirectoryContent searchParams={searchParams} />
        </Suspense>
      </main>
      <SiteFooter />
    </div>
  );
}
