"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { LayoutDashboard, Menu, Shield, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSupabaseUser } from "@/hooks/use-supabase-user";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

export function HeaderNav() {
  const router = useRouter();
  const pathname = usePathname();
  const { user, isLoading } = useSupabaseUser();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [hasBusinessAccess, setHasBusinessAccess] = useState(false);

  useEffect(() => {
    if (!mobileOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setMobileOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen]);

  const isAdmin = user?.app_metadata?.platform_role === "admin";

  useEffect(() => {
    if (!user) {
      return;
    }

    let mounted = true;
    const supabase = createSupabaseBrowserClient();
    supabase
      .from("business_members")
      .select("id")
      .eq("user_id", user.id)
      .eq("is_active", true)
      .limit(1)
      .then(
        ({ data }) => {
          if (mounted) {
            setHasBusinessAccess(Boolean(data && data.length > 0));
          }
        },
        () => {
          if (mounted) {
            setHasBusinessAccess(false);
          }
        },
      );

    return () => {
      mounted = false;
    };
  }, [user]);

  const showBusinessDashboard = Boolean(user) && hasBusinessAccess;

  async function handleSignOut() {
    setSigningOut(true);
    const supabase = createSupabaseBrowserClient();
    await supabase.auth.signOut();
    setSigningOut(false);
    setMobileOpen(false);
    router.push("/");
    router.refresh();
  }

  function navLinkClass(active: boolean) {
    return `whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors ${
      active
        ? "bg-accent text-accent-foreground"
        : "text-muted-foreground hover:bg-muted hover:text-foreground"
    }`;
  }

  return (
    <div className="flex items-center gap-2">
      <nav
        aria-label="Primary navigation"
        className="hidden items-center gap-1 md:flex"
      >
        <Link href="/#directory" className={navLinkClass(pathname === "/")}>
          Directory
        </Link>
        <Link href="/pricing" className={navLinkClass(pathname === "/pricing")}>
          Pricing
        </Link>

        {isLoading ? (
          <div className="ml-2 h-8 w-32 animate-pulse rounded-md bg-muted" />
        ) : user ? (
          <>
            {showBusinessDashboard && (
              <Link
                href="/dashboard"
                className={navLinkClass(Boolean(pathname?.startsWith("/dashboard")))}
              >
                <span className="inline-flex items-center gap-1.5">
                  <LayoutDashboard className="h-3.5 w-3.5" aria-hidden="true" />
                  Business Dashboard
                </span>
              </Link>
            )}
            <Link
              href="/account"
              className={navLinkClass(pathname === "/account")}
            >
              Account
            </Link>
            <Link
              href="/onboarding"
              className={navLinkClass(pathname === "/onboarding")}
            >
              Register Business
            </Link>
            {isAdmin && (
              <Link
                href="/admin"
                className={navLinkClass(Boolean(pathname?.startsWith("/admin")))}
              >
                <span className="inline-flex items-center gap-1.5 text-primary">
                  <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                  Admin
                </span>
              </Link>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleSignOut}
              disabled={signingOut}
              className="ml-1 whitespace-nowrap"
            >
              {signingOut ? "Signing out..." : "Sign out"}
            </Button>
          </>
        ) : (
          <>
            <Link
              href="/auth/login"
              className={navLinkClass(pathname === "/auth/login")}
            >
              Sign in
            </Link>
            <Button size="sm" asChild className="ml-1 whitespace-nowrap">
              <Link href="/auth/signup">Get started</Link>
            </Button>
          </>
        )}
      </nav>

      <button
        type="button"
        className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border text-foreground transition-colors hover:bg-muted md:hidden"
        onClick={() => setMobileOpen((prev) => !prev)}
        aria-expanded={mobileOpen}
        aria-label="Toggle navigation menu"
      >
        {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
      </button>

      {mobileOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Mobile navigation"
          className="absolute left-0 right-0 top-16 z-40 border-b border-border bg-card px-4 py-4 shadow-md md:hidden"
        >
          <div className="flex flex-col gap-2">
            <Link
              href="/#directory"
              onClick={() => setMobileOpen(false)}
              className="rounded-md px-3 py-2 text-sm font-medium text-foreground hover:bg-muted"
            >
              Directory
            </Link>
            <Link
              href="/pricing"
              onClick={() => setMobileOpen(false)}
              className="rounded-md px-3 py-2 text-sm font-medium text-foreground hover:bg-muted"
            >
              Pricing
            </Link>
            {user ? (
              <>
                {showBusinessDashboard && (
                  <Link
                    href="/dashboard"
                    onClick={() => setMobileOpen(false)}
                    className="rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-foreground"
                  >
                    Business Dashboard
                  </Link>
                )}
                <Link
                  href="/account"
                  onClick={() => setMobileOpen(false)}
                  className="rounded-md px-3 py-2 text-sm font-medium text-foreground hover:bg-muted"
                >
                  Account
                </Link>
                <Link
                  href="/onboarding"
                  onClick={() => setMobileOpen(false)}
                  className="rounded-md px-3 py-2 text-sm font-medium text-foreground hover:bg-muted"
                >
                  Register Business
                </Link>
                {isAdmin && (
                  <Link
                    href="/admin"
                    onClick={() => setMobileOpen(false)}
                    className="rounded-md px-3 py-2 text-sm font-medium text-primary hover:bg-muted"
                  >
                    Admin Console
                  </Link>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleSignOut}
                  disabled={signingOut}
                  className="mt-1 w-full"
                >
                  {signingOut ? "Signing out..." : "Sign out"}
                </Button>
              </>
            ) : (
              <>
                <Link
                  href="/auth/login"
                  onClick={() => setMobileOpen(false)}
                  className="rounded-md px-3 py-2 text-sm font-medium text-foreground hover:bg-muted"
                >
                  Sign in
                </Link>
                <Button size="sm" className="mt-1 w-full" asChild>
                  <Link
                    href="/auth/signup"
                    onClick={() => setMobileOpen(false)}
                  >
                    Get started
                  </Link>
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
