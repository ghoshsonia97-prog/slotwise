import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/api-response";
import { isUserEmailVerified, requireApiUser } from "@/lib/auth/guards";
import {
  enforceRateLimits,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { acceptStaffInviteSchema } from "@/schemas/team";

export async function POST(request: NextRequest) {
  const { user, errorResponse } = await requireApiUser();
  if (errorResponse || !user) {
    return errorResponse!;
  }

  if (!isUserEmailVerified(user) || !user.email) {
    return apiError(
      "FORBIDDEN",
      "Verify your account email address before accepting a staff invitation.",
      403,
    );
  }

  const { ipHash, errorResponse: ipError } = resolveRequiredClientIp(
    request.headers,
  );
  if (ipError || !ipHash) {
    return ipError!;
  }

  const admin = createSupabaseAdminClient();
  const rateLimit = await enforceRateLimits(
    [
      {
        bucketKey: `invite-accept:user-10m:${user.id}`,
        maxHits: 15,
        windowSeconds: 600,
        message: "Too many invitation acceptance attempts. Please wait briefly.",
      },
      {
        bucketKey: `invite-accept:ip-10m:${ipHash}`,
        maxHits: 20,
        windowSeconds: 600,
        message: "Too many invitation acceptance attempts from your network.",
      },
    ],
    { adminClient: admin },
  );
  if (!rateLimit.allowed && rateLimit.response) {
    return rateLimit.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = acceptStaffInviteSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Invalid invitation token.",
      400,
    );
  }

  const tokenHash = crypto
    .createHash("sha256")
    .update(parsed.data.token.trim(), "utf8")
    .digest("hex");

  const { data: invite, error: inviteErr } = await admin
    .from("staff_invites")
    .select("id, business_id, email, role, status, expires_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (inviteErr || !invite) {
    return apiError("NOT_FOUND", "Invitation not found or invalid.", 404);
  }

  if (invite.email.trim().toLowerCase() !== user.email.trim().toLowerCase()) {
    return apiError(
      "FORBIDDEN",
      "This invitation was sent to a different email address.",
      403,
    );
  }

  if (invite.status !== "pending") {
    return apiError(
      "POLICY_VIOLATION",
      `This invitation has already been ${invite.status}.`,
      409,
    );
  }

  if (new Date(invite.expires_at).getTime() <= Date.now()) {
    await admin
      .from("staff_invites")
      .update({ status: "expired" })
      .eq("id", invite.id)
      .eq("status", "pending");
    return apiError(
      "POLICY_VIOLATION",
      "This invitation has expired. Ask the business owner to send a new one.",
      410,
    );
  }

  const { data: business } = await admin
    .from("businesses")
    .select("id, name, status, owner_id")
    .eq("id", invite.business_id)
    .maybeSingle();

  if (
    !business ||
    (business.status !== "active" && business.status !== "pending_verification")
  ) {
    return apiError(
      "FORBIDDEN",
      "This business is currently unable to accept new team members.",
      403,
    );
  }

  const { data: existingMember } = await admin
    .from("business_members")
    .select("id, role, is_active")
    .eq("business_id", business.id)
    .eq("user_id", user.id)
    .maybeSingle();

  if (existingMember?.is_active) {
    return apiError(
      "SLOT_CONFLICT",
      "You are already an active member of this business workspace.",
      409,
    );
  }

  // Atomically claim the pending invite before inserting/updating membership.
  const nowIso = new Date().toISOString();
  const { data: claimedInvite, error: claimErr } = await admin
    .from("staff_invites")
    .update({
      status: "accepted",
      accepted_by: user.id,
      accepted_at: nowIso,
    })
    .eq("id", invite.id)
    .eq("status", "pending")
    .select("id, business_id, role")
    .maybeSingle();

  if (claimErr || !claimedInvite) {
    return apiError(
      "POLICY_VIOLATION",
      "Invitation could not be claimed because it was modified concurrently.",
      409,
    );
  }

  const { data: profile } = await admin
    .from("profiles")
    .select("full_name")
    .eq("id", user.id)
    .maybeSingle();

  const resolvedDisplayName =
    parsed.data.displayName?.trim() ||
    profile?.full_name?.trim() ||
    user.email.split("@")[0] ||
    "Team Member";

  let memberId: string;
  if (existingMember) {
    const { data: reactivated, error: reactivateErr } = await admin
      .from("business_members")
      .update({
        role: claimedInvite.role,
        display_name: resolvedDisplayName,
        is_active: true,
      })
      .eq("id", existingMember.id)
      .select("id")
      .single();
    if (reactivateErr || !reactivated) {
      return apiError(
        "INTERNAL_ERROR",
        "Unable to reactivate your team membership.",
        500,
      );
    }
    memberId = reactivated.id;
  } else {
    const { data: inserted, error: insertErr } = await admin
      .from("business_members")
      .insert({
        business_id: business.id,
        user_id: user.id,
        role: claimedInvite.role,
        display_name: resolvedDisplayName,
        is_active: true,
      })
      .select("id")
      .single();
    if (insertErr || !inserted) {
      return apiError(
        "INTERNAL_ERROR",
        "Unable to create your team membership.",
        500,
      );
    }
    memberId = inserted.id;
  }

  await Promise.all([
    admin.from("audit_logs").insert({
      business_id: business.id,
      actor_id: user.id,
      action: "staff.invite_accepted",
      target_type: "business_member",
      target_id: memberId,
      metadata: {
        inviteId: claimedInvite.id,
        role: claimedInvite.role,
      },
    }),
    admin.from("notifications").insert({
      user_id: business.owner_id,
      business_id: business.id,
      type: "staff_invite_accepted",
      title: "Team invitation accepted",
      body: `${resolvedDisplayName} accepted your ${claimedInvite.role} invitation for ${business.name}.`,
      action_url: `/dashboard/${business.id}/team`,
    }),
  ]);

  return apiSuccess({
    businessId: business.id,
    businessName: business.name,
    memberId,
    role: claimedInvite.role,
  });
}
