import type { Metadata } from "next";
import { Suspense } from "react";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { TeamManager } from "@/components/dashboard/team-manager";
import { requireBusinessAccessPage } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const metadata: Metadata = {
  title: "Team & Staff Invitations",
};

async function TeamPageContent({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const ctx = await requireBusinessAccessPage(
    businessId,
    `/dashboard/${businessId}/team`,
  );

  const isOwner = ctx.membership.role === "owner";

  const [membersRes, invitesRes] = await Promise.all([
    ctx.supabase
      .from("business_members")
      .select(
        "id, business_id, user_id, role, display_name, job_title, counter_label, is_active, is_accepting_queue",
      )
      .eq("business_id", ctx.business.id)
      .order("role", { ascending: true })
      .order("created_at", { ascending: true }),
    isOwner
      ? ctx.supabase
          .from("staff_invites")
          .select("id, email, role, status, expires_at, created_at")
          .eq("business_id", ctx.business.id)
          .order("created_at", { ascending: false })
          .limit(50)
      : Promise.resolve({ data: [] }),
  ]);

  const rawMembers = membersRes.data ?? [];
  const emailByUserId = new Map<string, string>();
  if (isOwner && rawMembers.length > 0) {
    const admin = createSupabaseAdminClient();
    const { data: profiles } = await admin
      .from("profiles")
      .select("id, email")
      .in(
        "id",
        rawMembers.map((m) => m.user_id),
      );
    for (const p of profiles ?? []) {
      emailByUserId.set(p.id, p.email);
    }
  }

  return (
    <DashboardShell
      business={ctx.business}
      membership={ctx.membership}
      memberships={ctx.memberships}
    >
      <TeamManager
        businessId={ctx.business.id}
        businessTimezone={ctx.business.timezone}
        primaryOwnerId={ctx.business.owner_id}
        isOwner={isOwner}
        initialMembers={rawMembers.map((m) => ({
          ...m,
          email: isOwner ? (emailByUserId.get(m.user_id) ?? null) : null,
        }))}
        initialInvites={invitesRes.data ?? []}
      />
    </DashboardShell>
  );
}

export default function BusinessTeamPage({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-background p-6">
          <div className="mx-auto max-w-6xl space-y-4">
            <div className="h-16 w-full animate-pulse rounded-xl border border-border bg-card" />
            <div className="h-96 w-full animate-pulse rounded-xl border border-border bg-card" />
          </div>
        </div>
      }
    >
      <TeamPageContent params={params} />
    </Suspense>
  );
}
