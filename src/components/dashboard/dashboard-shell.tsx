"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  CalendarDays,
  Clock,
  CreditCard,
  ExternalLink,
  EyeOff,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Plus,
  Settings,
  User,
  Users,
  Wrench,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import type { UserBusinessMembership } from "@/lib/auth/guards";
import { BUSINESS_STATUS_BADGE } from "@/lib/constants/business";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import type { Tables } from "@/types/database";

interface DashboardShellProps {
  business: Tables<"businesses">;
  membership: UserBusinessMembership;
  memberships: UserBusinessMembership[];
  errorNotice?: string;
  children: ReactNode;
}

export function DashboardShell({
  business,
  membership,
  memberships,
  errorNotice,
  children,
}: DashboardShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    if (!mobileNavOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setMobileNavOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileNavOpen]);

  const statusInfo = BUSINESS_STATUS_BADGE[business.status];
  const isVerified = business.status === "active";
  const isPublished = isVerified && Boolean(business.is_published);

  const activeMemberships = memberships.filter(
    (m) => m.is_active && m.business !== null,
  );

  const isOwner = membership.role === "owner";

  const navItems = [
    {
      label: "Overview",
      href: `/dashboard/${business.id}`,
      icon: LayoutDashboard,
      exact: true,
    },
    {
      label: "Appointments",
      href: `/dashboard/${business.id}/appointments`,
      icon: CalendarDays,
      exact: false,
    },
    {
      label: "Services",
      href: `/dashboard/${business.id}/services`,
      icon: Wrench,
      exact: false,
    },
    {
      label: "Availability",
      href: `/dashboard/${business.id}/availability`,
      icon: Clock,
      exact: false,
    },
    {
      label: "Team",
      href: `/dashboard/${business.id}/team`,
      icon: Users,
      exact: false,
    },
    {
      label: "Billing & Plan",
      href: `/dashboard/${business.id}/billing`,
      icon: CreditCard,
      exact: false,
      ownerOnly: true,
    },
    {
      label: "Business Settings",
      href: `/dashboard/${business.id}/settings`,
      icon: Settings,
      exact: false,
    },
  ].filter((item) => !item.ownerOnly || isOwner);

  function handleBusinessSwitch(nextBusinessId: string) {
    setMobileNavOpen(false);
    if (nextBusinessId === "__all__") {
      router.push("/dashboard?select=1");
      return;
    }
    if (nextBusinessId === "__new__") {
      router.push("/onboarding");
      return;
    }
    if (nextBusinessId && nextBusinessId !== business.id) {
      router.push(`/dashboard/${nextBusinessId}`);
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    const supabase = createSupabaseBrowserClient();
    await supabase.auth.signOut();
    setSigningOut(false);
    router.push("/");
    router.refresh();
  }

  function renderSidebarContent(inDrawer = false) {
    return (
      <div className="flex h-full flex-col justify-between">
        <div className="space-y-5 p-4">
          <div className="flex items-center justify-between">
            <Link
              href="/"
              className="flex items-center gap-2.5 text-foreground"
              onClick={() => setMobileNavOpen(false)}
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-xs">
                <CalendarClock className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="text-base font-semibold tracking-tight">
                Slotwise
              </span>
            </Link>
            {inDrawer && (
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setMobileNavOpen(false)}
                className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {activeMemberships.length > 0 && (
            <div className="space-y-1.5">
              <label
                htmlFor={inDrawer ? "workspace-switcher-mobile" : "workspace-switcher"}
                className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
              >
                Workspace
              </label>
              <select
                id={inDrawer ? "workspace-switcher-mobile" : "workspace-switcher"}
                value={business.id}
                onChange={(e) => handleBusinessSwitch(e.target.value)}
                className="flex h-9 w-full rounded-lg border border-input bg-background px-2.5 py-1 text-xs font-medium text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {activeMemberships.map((m) => (
                  <option key={m.id} value={m.business_id}>
                    {m.business?.name ?? "Business"} ({m.role})
                  </option>
                ))}
                <option value="__all__">All workspaces...</option>
                <option value="__new__">+ Register new business</option>
              </select>
            </div>
          )}

          <nav
            aria-label={
              isOwner
                ? "Business owner navigation"
                : "Business workspace navigation"
            }
            className="space-y-1"
          >
            {navItems.map((item) => {
              const active = item.exact
                ? pathname === item.href
                : pathname?.startsWith(item.href);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileNavOpen(false)}
                  className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                    active
                      ? "bg-primary text-primary-foreground shadow-xs"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="space-y-1 border-t border-sidebar-border p-4 text-xs">
          <Link
            href="/account"
            onClick={() => setMobileNavOpen(false)}
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <User className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Personal Account</span>
          </Link>
          <Link
            href="/dashboard?select=1"
            onClick={() => setMobileNavOpen(false)}
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Building2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>All Workspaces</span>
          </Link>
          <button
            type="button"
            onClick={handleSignOut}
            disabled={signingOut}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{signingOut ? "Signing out..." : "Sign out"}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-sidebar-border bg-sidebar lg:block">
        <div className="sticky top-0 h-screen overflow-y-auto">
          {renderSidebarContent(false)}
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Workspace navigation"
          className="fixed inset-0 z-50 flex lg:hidden"
        >
          <div
            className="fixed inset-0 bg-black/40"
            aria-hidden="true"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 h-full w-72 border-r border-sidebar-border bg-sidebar shadow-xl">
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Workspace Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b border-border bg-card">
          <div className="flex h-16 items-center justify-between gap-3 px-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                aria-label="Open navigation menu"
                aria-expanded={mobileNavOpen}
                onClick={() => setMobileNavOpen(true)}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border text-foreground hover:bg-muted lg:hidden"
              >
                <Menu className="h-4 w-4" />
              </button>

              {business.logo_url ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={business.logo_url}
                  alt={`${business.name} logo`}
                  className="h-8 w-8 shrink-0 rounded-lg border border-border object-cover"
                />
              ) : (
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
                  <Building2 className="h-4 w-4" aria-hidden="true" />
                </span>
              )}

              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="truncate text-base font-semibold tracking-tight text-foreground sm:text-lg">
                    {business.name}
                  </h1>
                  <Badge variant="outline" className={statusInfo.className}>
                    {statusInfo.label}
                  </Badge>
                  {isVerified && (
                    <Badge
                      variant="outline"
                      className={
                        isPublished
                          ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
                          : "border-border bg-muted text-muted-foreground"
                      }
                    >
                      {isPublished ? "Live" : "Unpublished"}
                    </Badge>
                  )}
                  <Badge
                    variant="outline"
                    className="hidden capitalize sm:inline-flex"
                  >
                    {membership.role}
                  </Badge>
                </div>
                <p className="hidden truncate text-xs text-muted-foreground sm:block">
                  <span className="font-mono">/b/{business.slug}</span> ·{" "}
                  {business.timezone}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {isPublished ? (
                <Button variant="outline" size="sm" asChild>
                  <Link href={`/b/${business.slug}`}>
                    <span className="hidden sm:inline">View public page</span>
                    <span className="sm:hidden">Storefront</span>
                    <ExternalLink className="ml-1.5 h-3.5 w-3.5" />
                  </Link>
                </Button>
              ) : isVerified ? (
                <Button
                  variant="outline"
                  size="sm"
                  title="Storefront is unpublished — manage visibility in Settings"
                  asChild
                >
                  <Link href={`/dashboard/${business.id}/settings`}>
                    <EyeOff className="mr-1.5 h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Unpublished</span>
                    <span className="sm:hidden">Hidden</span>
                  </Link>
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled
                  title="Public storefront unlocks after platform verification"
                >
                  <Lock className="mr-1.5 h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Storefront locked</span>
                  <span className="sm:hidden">Locked</span>
                </Button>
              )}

              <Button
                variant="outline"
                size="sm"
                className="hidden md:inline-flex"
                asChild
              >
                <Link href="/onboarding">
                  <Plus className="mr-1.5 h-3.5 w-3.5" />
                  New business
                </Link>
              </Button>

              <ThemeToggle />
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 space-y-6 px-4 py-6 sm:px-6 sm:py-8">
          {errorNotice === "owner_required" && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Business owner permissions are required to perform that action.
              </span>
            </div>
          )}

          {!isVerified && (
            <div
              role="status"
              className="flex flex-col justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200 sm:flex-row sm:items-center"
            >
              <div className="flex items-start gap-2.5">
                <Lock className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-semibold">
                    {business.status === "pending_verification"
                      ? "Verification pending — operational features locked"
                      : `Business ${statusInfo.label.toLowerCase()} — operational features paused`}
                  </p>
                  <p className="text-xs opacity-90 sm:text-sm">
                    {statusInfo.description}
                  </p>
                </div>
              </div>
              <Button variant="outline" size="sm" className="shrink-0" asChild>
                <Link href={`/dashboard/${business.id}/settings`}>
                  Review Business Profile
                </Link>
              </Button>
            </div>
          )}

          {isVerified && !isPublished && (
            <div
              role="status"
              className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-muted/50 px-4 py-3.5 text-sm text-foreground sm:flex-row sm:items-center"
            >
              <div className="flex items-start gap-2.5">
                <EyeOff className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <div>
                  <p className="font-semibold">
                    Storefront is unpublished — hidden from the marketplace
                  </p>
                  <p className="text-xs text-muted-foreground sm:text-sm">
                    Your business is verified, so dashboard tools, reminders,
                    and existing appointments remain active, while new public
                    discovery and bookings are paused.
                  </p>
                </div>
              </div>
              {membership.role === "owner" && (
                <Button variant="outline" size="sm" className="shrink-0" asChild>
                  <Link href={`/dashboard/${business.id}/settings`}>
                    Publish Storefront
                  </Link>
                </Button>
              )}
            </div>
          )}

          {children}
        </main>
      </div>
    </div>
  );
}
