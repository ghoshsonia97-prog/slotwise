import type { ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, FileText } from "lucide-react";
import { SiteFooter } from "@/components/layout/site-footer";
import { SiteHeader } from "@/components/layout/site-header";
import { Badge } from "@/components/ui/badge";

interface PolicyPageShellProps {
  title: string;
  subtitle: string;
  children: ReactNode;
}

/**
 * Shared layout shell for Slotwise informational and compliance draft pages.
 * Keeps staging draft disclosures visible and prevents duplicated page chrome.
 */
export function PolicyPageShell({
  title,
  subtitle,
  children,
}: PolicyPageShellProps) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <SiteHeader />
      <main className="flex-1 py-12 sm:py-16">
        <div className="mx-auto max-w-4xl space-y-8 px-4 sm:px-6">
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-xs leading-relaxed text-amber-950">
            <div className="flex items-start gap-2.5">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <p className="font-semibold">
                  DRAFT DOCUMENT — INTERNAL STAGING REVIEW ONLY
                </p>
                <p>
                  This page is an unfinalized draft prepared for internal
                  review. Bracketed{" "}
                  <span className="font-mono font-semibold">
                    [TO BE CONFIRMED]
                  </span>{" "}
                  fields must be completed with verified legal entity, domain,
                  support, and legal counsel approvals before submission to
                  payment gateways or production launch.
                </p>
              </div>
            </div>
          </div>

          <header className="space-y-3 border-b border-border pb-6">
            <Badge variant="outline" className="gap-1.5 text-xs">
              <FileText className="h-3.5 w-3.5 text-primary" />
              Draft Policy &amp; Platform Disclosure
            </Badge>
            <h1 className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
              {title}
            </h1>
            <p className="text-sm leading-relaxed text-muted-foreground sm:text-base">
              {subtitle}
            </p>
          </header>

          <article className="space-y-8 text-sm leading-relaxed text-foreground">
            {children}
          </article>

          <nav
            aria-label="Policy navigation"
            className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-6 text-xs text-muted-foreground"
          >
            <Link href="/about" className="hover:text-foreground">
              About Slotwise (Draft)
            </Link>
            <Link href="/contact" className="hover:text-foreground">
              Contact &amp; Support (Draft)
            </Link>
            <Link href="/pricing" className="hover:text-foreground">
              Pricing
            </Link>
            <Link href="/privacy" className="hover:text-foreground">
              Privacy Policy (Draft)
            </Link>
            <Link href="/terms" className="hover:text-foreground">
              Terms &amp; Conditions (Draft)
            </Link>
            <Link href="/cancellation-policy" className="hover:text-foreground">
              Cancellation Policy (Draft)
            </Link>
            <Link href="/refund-policy" className="hover:text-foreground">
              Refund Policy (Draft)
            </Link>
          </nav>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
