import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { isUserEmailVerified, requireApiUser } from "@/lib/auth/guards";
import {
  enforceRateLimits,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import {
  evaluateStaffSeatQuota,
  loadBusinessSubscriptionOverview,
} from "@/lib/subscriptions/entitlements";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { acceptStaffInviteSchema } from "@/schemas/team";

export async function POST(request: NextRequest) {
  const { user, errorResponse } = await requireApiUser();
  if (errorResponse || !user) {
    return errorResponse!;
  }

  if (!isUserEmailVerified(user) || !user.email) {
    return apiPrivateError(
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
    return apiPrivateError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = acceptStaffInviteSchema.safeParse(body);
  if (!parsed.success) {
    return apiPrivateError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Invalid invitation token.",
      400,
    );
  }

  const tokenHash = crypto
    .createHash("sha256")
    .update(parsed.data.token.trim(), "utf8")
    .digest("hex");

  const { data: rpcData, error: rpcErr } = await admin.rpc(
    "accept_staff_invite_with_quota",
    {
      p_token_hash: tokenHash,
      p_user_id: user.id,
      p_user_email: user.email,
      p_display_name: parsed.data.displayName?.trim() ?? null,
    },
  );

  if (!rpcErr) {
    const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
    if (!row) {
      return apiPrivateError("INTERNAL_ERROR", "Unable to process invitation.", 500);
    }

    if (row.outcome !== "ACCEPTED") {
      return apiPrivateError(
        (row.outcome as
          | "NOT_FOUND"
          | "FORBIDDEN"
          | "POLICY_VIOLATION"
          | "SLOT_CONFLICT") ?? "POLICY_VIOLATION",
        row.message,
        row.status_code || 409,
      );
    }

    if (
      !row.business_id ||
      !row.business_name ||
      !row.business_owner_id ||
      !row.member_id ||
      !row.invite_id ||
      !row.role
    ) {
      return apiPrivateError("INTERNAL_ERROR", "Incomplete invitation acceptance result.", 500);
    }

    const resolvedDisplayName = row.resolved_display_name || "Team Member";
    await Promise.all([
      admin.from("audit_logs").insert({
        business_id: row.business_id,
        actor_id: user.id,
        action: "staff.invite_accepted",
        target_type: "business_member",
        target_id: row.member_id,
        metadata: {
          inviteId: row.invite_id,
          role: row.role,
        },
      }),
      admin.from("notifications").insert({
        user_id: row.business_owner_id,
        business_id: row.business_id,
        type: "staff_invite_accepted",
        title: "Team invitation accepted",
        body: `${resolvedDisplayName} accepted your ${row.role} invitation for ${row.business_name}.`,
        action_url: `/dashboard/${row.business_id}/team`,
      }),
    ]);

    return apiPrivateSuccess({
      businessId: row.business_id,
      businessName: row.business_name,
      memberId: row.member_id,
      role: row.role,
    });
  }

  if (rpcErr.code !== "42883" && rpcErr.code !== "PGRST202") {
    console.error("[invites/accept] RPC failed:", rpcErr.message);
    return apiPrivateError("INTERNAL_ERROR", "Unable to accept invitation.", 500);
  }

  const { data: invite, error: inviteErr } = await admin
    .from("staff_invites")
    .select("id, business_id, email, role, status, expires_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (inviteErr || !invite) {
    return apiPrivateError("NOT_FOUND", "Invitation not found or invalid.", 404);
  }

  if (invite.email.trim().toLowerCase() !== user.email.trim().toLowerCase()) {
    return apiPrivateError(
      "FORBIDDEN",
      "This invitation was sent to a different email address.",
      403,
    );
  }

  if (invite.status !== "pending") {
    return apiPrivateError(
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
    return apiPrivateError(
      "POLICY_VIOLATION",
      "This invitation has expired. Ask the business owner to send a new one.",
      410,
    );
  }

  const { data: business } = await admin
    .from("businesses")
    .select("id, name, status, owner_id, timezone")
    .eq("id", invite.business_id)
    .maybeSingle();

  if (
    !business ||
    (business.status !== "active" && business.status !== "pending_verification")
  ) {
    return apiPrivateError(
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
    return apiPrivateError(
      "SLOT_CONFLICT",
      "You are already an active member of this business workspace.",
      409,
    );
  }

  const subOverview = await loadBusinessSubscriptionOverview(
    admin,
    business.id,
    business.owner_id,
    business.timezone,
  );
  const seatQuota = evaluateStaffSeatQuota({
    entitlements: subOverview.entitlements,
    activeStaffCount: subOverview.usage.activeStaffCount,
    enforcePlanLimits: subOverview.settings.enforce_plan_limits,
  });
  if (!seatQuota.allowed) {
    return apiPrivateError(
      "POLICY_VIOLATION",
      `This business has reached the ${subOverview.effectivePlan.name} team seat limit (${seatQuota.limit} active). Ask the business owner to upgrade their subscription plan.`,
      403,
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
    return apiPrivateError(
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
      return apiPrivateError(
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
      return apiPrivateError(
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

  return apiPrivateSuccess({
    businessId: business.id,
    businessName: business.name,
    memberId,
    role: claimedInvite.role,
  });
}
