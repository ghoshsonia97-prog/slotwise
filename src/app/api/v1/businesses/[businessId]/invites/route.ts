import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { after } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import {
  enforceRateLimits,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import { flushPendingNotificationsSafely } from "@/lib/notifications/booking-events";
import { enqueueNotificationEvent, getAppBaseUrl } from "@/lib/notifications/outbox";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  evaluateStaffSeatQuota,
  loadBusinessSubscriptionOverview,
} from "@/lib/subscriptions/entitlements";
import { createStaffInviteSchema } from "@/schemas/team";

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function escapeIlikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { businessId } = await context.params;
  const { user, supabase, business, errorResponse } =
    await requireApiBusinessAccess(businessId, { requireOwner: true });
  if (errorResponse || !supabase || !business || !user) {
    return errorResponse!;
  }

  if (business.status !== "active" && business.status !== "pending_verification") {
    return apiPrivateError(
      "FORBIDDEN",
      `Staff invitations cannot be issued while business status is ${business.status}.`,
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
        bucketKey: `team-invite:biz-1h:${business.id}:${ipHash}`,
        maxHits: 20,
        windowSeconds: 3600,
        message: "Too many invitations sent recently. Please wait before sending more.",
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

  const parsed = createStaffInviteSchema.safeParse(body);
  if (!parsed.success) {
    return apiPrivateError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Invalid invitation details.",
      400,
      { issues: parsed.error.flatten().fieldErrors },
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
      `Your ${subOverview.effectivePlan.name} plan allows up to ${seatQuota.limit} team member(s). Upgrade your plan to invite more staff.`,
      403,
    );
  }

  const normalizedEmail = parsed.data.email.trim().toLowerCase();
  const escapedEmailPattern = escapeIlikePattern(normalizedEmail);

  // Block inviting users who already belong to this business.
  const { data: existingProfile } = await admin
    .from("profiles")
    .select("id, email")
    .ilike("email", escapedEmailPattern)
    .maybeSingle();

  if (
    existingProfile &&
    String(existingProfile.email ?? "").trim().toLowerCase() === normalizedEmail
  ) {
    const { data: existingMember } = await supabase
      .from("business_members")
      .select("id, is_active")
      .eq("business_id", business.id)
      .eq("user_id", existingProfile.id)
      .maybeSingle();

    if (existingMember?.is_active) {
      return apiPrivateError(
        "SLOT_CONFLICT",
        "This user is already an active member of your business team.",
        409,
      );
    }
  }

  // Revoke any previous pending invite for the same email to keep one active invite token.
  await supabase
    .from("staff_invites")
    .update({ status: "revoked" })
    .eq("business_id", business.id)
    .ilike("email", escapedEmailPattern)
    .eq("status", "pending");

  const rawToken = crypto.randomBytes(24).toString("hex");
  const tokenHash = crypto
    .createHash("sha256")
    .update(rawToken, "utf8")
    .digest("hex");
  const expiresAtIso = new Date(Date.now() + INVITE_TTL_MS).toISOString();

  const { data: invite, error: insertErr } = await supabase
    .from("staff_invites")
    .insert({
      business_id: business.id,
      invited_by: user.id,
      email: normalizedEmail,
      role: parsed.data.role,
      token_hash: tokenHash,
      status: "pending",
      expires_at: expiresAtIso,
    })
    .select(
      "id, business_id, invited_by, email, role, status, expires_at, created_at",
    )
    .single();

  if (insertErr || !invite) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to create staff invitation.", 500);
  }

  const acceptUrl = `${getAppBaseUrl()}/invites/accept?token=${encodeURIComponent(rawToken)}`;

  await Promise.all([
    admin.from("audit_logs").insert({
      business_id: business.id,
      actor_id: user.id,
      action: "staff.invite_created",
      target_type: "staff_invite",
      target_id: invite.id,
      metadata: {
        role: invite.role,
        expiresAt: invite.expires_at,
      },
    }),
    enqueueNotificationEvent(
      {
        idempotencyKey: `staff_invite:${invite.id}`,
        recipientEmail: normalizedEmail,
        templateName: "staff_invite",
        payload: {
          businessId: business.id,
          businessName: business.name,
          businessSlug: business.slug,
          timezone: business.timezone,
          inviteAcceptUrl: acceptUrl,
          inviteRole: invite.role,
          inviteExpiresAt: new Date(expiresAtIso).toUTCString(),
        },
      },
      admin,
    ),
  ]);

  try {
    after(() => flushPendingNotificationsSafely({ limit: 5 }));
  } catch {
    void flushPendingNotificationsSafely({ limit: 5 });
  }

  return apiPrivateSuccess({ invite, acceptUrl }, 201);
}
