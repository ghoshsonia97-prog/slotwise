import type { Metadata } from "next";
import { Suspense } from "react";
import { ShieldCheck } from "lucide-react";
import { AdminConsole } from "@/components/admin/admin-console";
import { SiteFooter } from "@/components/layout/site-footer";
import { SiteHeader } from "@/components/layout/site-header";
import { requirePlatformAdminPage } from "@/lib/auth/guards";

export const metadata: Metadata = {
  title: "Platform Admin",
};

async function AdminGate() {
  await requirePlatformAdminPage();
  return <AdminConsole />;
}

export default function AdminPage() {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <SiteHeader />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
        <div className="mb-8 flex flex-col justify-between gap-4 border-b border-border/70 pb-6 sm:flex-row sm:items-end">
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/8 px-2.5 py-0.5 text-xs font-medium text-primary">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Platform Governance
            </span>
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
              Platform Administration
            </h1>
            <p className="text-sm text-muted-foreground">
              Verify business registrations, manage directory categories, and
              review platform audit trails.
            </p>
          </div>
        </div>

        <Suspense
          fallback={
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-24 animate-pulse rounded-xl border border-border bg-card"
                  />
                ))}
              </div>
              <div className="h-96 w-full animate-pulse rounded-xl border border-border bg-card" />
            </div>
          }
        >
          <AdminGate />
        </Suspense>
      </main>
      <SiteFooter />
    </div>
  );
}
