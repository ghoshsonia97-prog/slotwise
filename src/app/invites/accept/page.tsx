import type { Metadata } from "next";
import { Suspense } from "react";
import { AcceptInviteCard } from "@/components/invites/accept-invite-card";
import { SiteFooter } from "@/components/layout/site-footer";
import { SiteHeader } from "@/components/layout/site-header";
import { getServerAuthContext } from "@/lib/auth/guards";

export const metadata: Metadata = {
  title: "Accept Team Invitation",
};

async function AcceptInviteContent({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const [params, ctx] = await Promise.all([
    searchParams,
    getServerAuthContext(),
  ]);

  return (
    <AcceptInviteCard
      token={(params.token ?? "").trim()}
      isSignedIn={Boolean(ctx)}
      userEmail={ctx?.user.email ?? null}
      isEmailVerified={ctx?.isEmailVerified ?? false}
      defaultDisplayName={ctx?.profile?.full_name ?? ""}
    />
  );
}

export default function AcceptInvitePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-6xl flex-1 items-center justify-center px-4 py-12 sm:px-6">
        <Suspense
          fallback={
            <div className="h-64 w-full max-w-md animate-pulse rounded-xl border border-border bg-card" />
          }
        >
          <AcceptInviteContent searchParams={searchParams} />
        </Suspense>
      </main>
      <SiteFooter />
    </div>
  );
}
