import { NextResponse, type NextRequest } from "next/server";
import {
  PRIVATE_NO_STORE_HEADERS,
  apiPrivateError,
  apiPrivateSuccess,
} from "@/lib/api-response";
import {
  isUserEmailVerified,
  isUserPlatformAdmin,
  requireApiUser,
} from "@/lib/auth/guards";
import { updateProfileSchema } from "@/schemas/profile";

export async function GET() {
  const { user, supabase, errorResponse } = await requireApiUser();
  if (errorResponse || !user) {
    return (
      errorResponse ??
      NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: PRIVATE_NO_STORE_HEADERS },
      )
    );
  }

  const [profileRes, membershipsRes] = await Promise.all([
    supabase.from("profiles").select("*").eq("id", user.id).maybeSingle(),
    supabase
      .from("business_members")
      .select(
        "id, business_id, role, display_name, is_active, business:businesses(id, name, slug, status, timezone)",
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
  ]);

  if (profileRes.error) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to load profile.", 500);
  }

  return apiPrivateSuccess({
    userId: user.id,
    email: user.email,
    isEmailVerified: isUserEmailVerified(user),
    isPlatformAdmin: isUserPlatformAdmin(user),
    profile: profileRes.data,
    memberships: membershipsRes.data ?? [],
  });
}

export async function PATCH(request: NextRequest) {
  const { user, supabase, errorResponse } = await requireApiUser();
  if (errorResponse || !user) {
    return (
      errorResponse ??
      NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: PRIVATE_NO_STORE_HEADERS },
      )
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiPrivateError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = updateProfileSchema.safeParse(body);
  if (!parsed.success) {
    return apiPrivateError("BAD_REQUEST", "Validation failed.", 400, {
      issues: parsed.error.flatten().fieldErrors,
    });
  }

  const { data, error } = await supabase
    .from("profiles")
    .update({
      full_name: parsed.data.fullName,
      phone: parsed.data.phone,
      preferred_timezone: parsed.data.preferredTimezone,
      email_reminders_enabled: parsed.data.emailRemindersEnabled,
    })
    .eq("id", user.id)
    .select("*")
    .single();

  if (error) {
    return apiPrivateError("INTERNAL_ERROR", "Unable to update profile.", 500);
  }

  return apiPrivateSuccess({ profile: data });
}
