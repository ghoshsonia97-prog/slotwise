import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { businessId } = await context.params;
  const { supabase, membership, business, errorResponse } =
    await requireApiBusinessAccess(businessId);
  if (errorResponse || !supabase || !business || !membership) {
    return errorResponse!;
  }

  const isOwner = membership.role === "owner";

  const [membersRes, invitesRes] = await Promise.all([
    supabase
      .from("business_members")
      .select(
        "id, business_id, user_id, role, display_name, job_title, counter_label, is_active, is_accepting_queue, created_at, updated_at",
      )
      .eq("business_id", business.id)
      .order("role", { ascending: true })
      .order("created_at", { ascending: true }),
    isOwner
      ? supabase
          .from("staff_invites")
          .select(
            "id, business_id, invited_by, email, role, status, expires_at, accepted_by, accepted_at, created_at",
          )
          .eq("business_id", business.id)
          .order("created_at", { ascending: false })
          .limit(50)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (membersRes.error || invitesRes.error) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to load team roster.", 500);
  }

  const members = membersRes.data ?? [];
  const emailByUserId = new Map<string, string>();
  if (isOwner && members.length > 0) {
    const admin = createSupabaseAdminClient();
    const { data: profiles } = await admin
      .from("profiles")
      .select("id, email")
      .in(
        "id",
        members.map((m) => m.user_id),
      );
    for (const p of profiles ?? []) {
      emailByUserId.set(p.id, p.email);
    }
  }

  return apiPrivateSuccess({
    isOwner,
    primaryOwnerId: business.owner_id,
    members: members.map((m) => ({
      ...m,
      email: isOwner ? (emailByUserId.get(m.user_id) ?? null) : null,
    })),
    invites: isOwner ? (invitesRes.data ?? []) : [],
  });
}
