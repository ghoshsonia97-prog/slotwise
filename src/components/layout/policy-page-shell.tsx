import type { ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, FileText } from "lucide-react";
import { SiteFooter } from "@/components/layout/site-footer";
import { SiteHeader } from "@/components/layout/site-header";
import { Badge } from "@/components/ui/badge";

interface PolicyNavItem {
  href: string;
  label: string;
}

const POLICY_NAV_ITEMS: readonly PolicyNavItem[] = [
  { href: "/about", label: "About Slotwise (Draft)" },
  { href: "/contact", label: "Contact & Support (Draft)" },
  { href: "/pricing", label: "Pricing" },
  { href: "/privacy", label: "Privacy Policy (Draft)" },
  { href: "/terms", label: "Terms & Conditions (Draft)" },
  { href: "/cancellation-policy", label: "Cancellation Policy (Draft)" },
  { href: "/refund-policy", label: "Refund Policy (Draft)" },
];

export interface PolicyStatusItem {
  label: string;
  value: string;
}

interface PolicyPageShellProps {
  title: string;
  subtitle: string;
  currentPath?: string;
  statusItems?: readonly PolicyStatusItem[];
  children: ReactNode;
}

/**
 * Shared layout shell for Slotwise informational and compliance draft pages.
 * Keeps draft disclosures, operational status, and accessible policy navigation consistent.
 */
export function PolicyPageShell({
  title,
  subtitle,
  currentPath,
  statusItems,
  children,
}: PolicyPageShellProps) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <SiteHeader />
      <main className="flex-1 py-10 sm:py-16">
        <div className="mx-auto max-w-4xl space-y-8 px-4 sm:px-6">
          <div
            role="note"
            aria-label="Draft policy notice"
            className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs leading-relaxed text-amber-950"
          >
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
                  support, and legal counsel approvals before commercial launch
                  or gateway verification.
                </p>
              </div>
            </div>
          </div>

          <header className="space-y-3 border-b border-border pb-6">
            <Badge
              variant="outline"
              className="gap-1.5 border-primary/25 bg-accent text-xs font-medium text-accent-foreground"
            >
              <FileText className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              Draft Policy &amp; Platform Disclosure
            </Badge>
            <h1 className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
              {title}
            </h1>
            <p className="text-sm leading-relaxed text-muted-foreground sm:text-base">
              {subtitle}
            </p>

            {statusItems && statusItems.length > 0 && (
              <dl className="grid gap-3 pt-3 sm:grid-cols-3">
                {statusItems.map((item) => (
                  <div
                    key={item.label}
                    className="rounded-lg border border-border bg-card px-3.5 py-2.5"
                  >
                    <dt className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                      {item.label}
                    </dt>
                    <dd className="mt-0.5 text-xs font-semibold text-foreground">
                      {item.value}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </header>

          <article className="space-y-6 text-sm leading-relaxed text-foreground">
            {children}
          </article>

          <nav
            aria-label="Policy navigation"
            className="flex flex-wrap items-center gap-2 border-t border-border pt-6 text-xs"
          >
            {POLICY_NAV_ITEMS.map((item) => {
              const isActive = currentPath === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={isActive ? "page" : undefined}
                  className={`rounded-md px-2.5 py-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
                    isActive
                      ? "bg-accent font-semibold text-accent-foreground"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
