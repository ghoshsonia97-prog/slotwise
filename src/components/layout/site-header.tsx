import { Suspense } from "react";
import Link from "next/link";
import { CalendarClock } from "lucide-react";
import { HeaderNav } from "@/components/layout/header-nav";
import { ThemeToggle } from "@/components/ui/theme-toggle";

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-card">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <Link
          href="/"
          className="flex items-center gap-2.5 text-foreground transition-opacity hover:opacity-90"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-xs">
            <CalendarClock className="h-4 w-4" aria-hidden="true" />
          </span>
          <span className="text-base font-semibold tracking-tight sm:text-lg">
            Slotwise
          </span>
        </Link>

        <div className="flex items-center gap-2">
          <Suspense
            fallback={<div className="h-8 w-36 animate-pulse rounded-md bg-muted" />}
          >
            <HeaderNav />
          </Suspense>
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
