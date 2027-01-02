import Link from "next/link";
import { CalendarClock } from "lucide-react";

const FOOTER_LINK_CLASS =
  "rounded-xs transition-colors hover:text-foreground hover:underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

export function SiteFooter() {
  return (
    <footer className="border-t border-border bg-card">
      <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-5">
          <div className="space-y-2.5 sm:col-span-2 lg:col-span-2">
            <Link
              href="/"
              className="inline-flex items-center gap-2 rounded-md text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
                <CalendarClock className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="font-semibold tracking-tight">Slotwise</span>
            </Link>
            <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
              Every appointment, beautifully organized. Conflict-free scheduling
              and tenant-isolated booking operations for modern service
              businesses.
            </p>
          </div>

          <div className="space-y-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-foreground">
              For Customers
            </h2>
            <ul className="space-y-1.5 text-xs text-muted-foreground">
              <li>
                <Link href="/#directory" className={FOOTER_LINK_CLASS}>
                  Browse Businesses
                </Link>
              </li>
              <li>
                <Link href="/account" className={FOOTER_LINK_CLASS}>
                  My Bookings
                </Link>
              </li>
              <li>
                <Link href="/auth/login" className={FOOTER_LINK_CLASS}>
                  Customer Sign In
                </Link>
              </li>
            </ul>
          </div>

          <div className="space-y-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-foreground">
              For Businesses
            </h2>
            <ul className="space-y-1.5 text-xs text-muted-foreground">
              <li>
                <Link href="/pricing" className={FOOTER_LINK_CLASS}>
                  Pricing &amp; Plans
                </Link>
              </li>
              <li>
                <Link href="/onboarding" className={FOOTER_LINK_CLASS}>
                  Register Your Business
                </Link>
              </li>
              <li>
                <Link href="/dashboard" className={FOOTER_LINK_CLASS}>
                  Owner Dashboard
                </Link>
              </li>
              <li>
                <Link href="/api/health" className={FOOTER_LINK_CLASS}>
                  System Health
                </Link>
              </li>
            </ul>
          </div>

          <div className="space-y-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-foreground">
              Policies (Draft)
            </h2>
            <ul className="space-y-1.5 text-xs text-muted-foreground">
              <li>
                <Link href="/about" className={FOOTER_LINK_CLASS}>
                  About Slotwise
                </Link>
              </li>
              <li>
                <Link href="/contact" className={FOOTER_LINK_CLASS}>
                  Contact &amp; Support
                </Link>
              </li>
              <li>
                <Link href="/privacy" className={FOOTER_LINK_CLASS}>
                  Privacy Policy
                </Link>
              </li>
              <li>
                <Link href="/terms" className={FOOTER_LINK_CLASS}>
                  Terms &amp; Conditions
                </Link>
              </li>
              <li>
                <Link href="/cancellation-policy" className={FOOTER_LINK_CLASS}>
                  Cancellation Policy
                </Link>
              </li>
              <li>
                <Link href="/refund-policy" className={FOOTER_LINK_CLASS}>
                  Refund Policy
                </Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-8 flex flex-col justify-between gap-2 border-t border-border pt-6 text-xs text-muted-foreground sm:flex-row sm:items-center">
          <span>Slotwise Scheduling Platform</span>
          <span>PostgreSQL Exclusion-Backed Double-Booking Protection</span>
        </div>
      </div>
    </footer>
  );
}
