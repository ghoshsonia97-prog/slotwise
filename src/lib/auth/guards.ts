import { redirect } from "next/navigation";
import type { User } from "@supabase/supabase-js";
import { apiPrivateError } from "@/lib/api-response";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { uuidSchema } from "@/schemas/common";
import type { BusinessStatus, MemberRole, Tables } from "@/types/database";

export interface UserBusinessMembership {
  id: string;
  business_id: string;
  role: MemberRole;
  display_name: string;
  is_active: boolean;
  business: {
    id: string;
    name: string;
    slug: string;
    status: BusinessStatus;
    is_published: boolean;
    timezone: string;
  } | null;
}

export interface ServerAuthContext {
  user: User;
  isEmailVerified: boolean;
  isPlatformAdmin: boolean;
  profile: Tables<"profiles"> | null;
  memberships: UserBusinessMembership[];
}

/**
 * Checks platform admin privileges strictly from trusted app_metadata.
 * Never reads user_metadata or user-editable profile fields.
 */
export function isUserPlatformAdmin(user: User | null | undefined): boolean {
  if (!user) return false;
  return user.app_metadata?.platform_role === "admin";
}

export function isUserEmailVerified(user: User | null | undefined): boolean {
  if (!user) return false;
  return Boolean(user.email_confirmed_at);
}

/**
 * Loads the current verified Supabase user, profile, and tenant memberships
 * using the user-scoped SSR client (enforcing RLS).
 */
export async function getServerAuthContext(): Promise<ServerAuthContext | null> {
  if (typeof window !== "undefined") {
    throw new Error("getServerAuthContext() is strictly server-only.");
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    return null;
  }

  const [profileRes, initialMembershipsRes] = await Promise.all([
    supabase.from("profiles").select("*").eq("id", user.id).maybeSingle(),
    supabase
      .from("business_members")
      .select(
        "id, business_id, role, display_name, is_active, business:businesses(id, name, slug, status, is_published, timezone)",
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
  ]);

  let membershipRows = initialMembershipsRes.data as
    | Array<{
        id: string;
        business_id: string;
        role: MemberRole;
        display_name: string;
        is_active: boolean;
        business:
          | {
              id: string;
              name: string;
              slug: string;
              status: BusinessStatus;
              is_published?: boolean;
              timezone: string;
            }
          | Array<{
              id: string;
              name: string;
              slug: string;
              status: BusinessStatus;
              is_published?: boolean;
              timezone: string;
            }>
          | null;
      }>
    | null;

  if (initialMembershipsRes.error?.code === "42703") {
    const fallbackRes = await supabase
      .from("business_members")
      .select(
        "id, business_id, role, display_name, is_active, business:businesses(id, name, slug, status, timezone)",
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });
    membershipRows = fallbackRes.data as typeof membershipRows;
  }

  const rawMemberships = membershipRows ?? [];

  const memberships: UserBusinessMembership[] = rawMemberships.map((m) => {
    const biz = Array.isArray(m.business) ? (m.business[0] ?? null) : m.business;
    return {
      id: m.id,
      business_id: m.business_id,
      role: m.role,
      display_name: m.display_name,
      is_active: m.is_active,
      business: biz
        ? {
            id: biz.id,
            name: biz.name,
            slug: biz.slug,
            status: biz.status,
            is_published: Boolean(biz.is_published),
            timezone: biz.timezone,
          }
        : null,
    };
  });

  return {
    user,
    isEmailVerified: isUserEmailVerified(user),
    isPlatformAdmin: isUserPlatformAdmin(user),
    profile: profileRes.data ?? null,
    memberships,
  };
}

export async function requireAuthenticatedPage(
  nextPath: string,
): Promise<ServerAuthContext> {
  const ctx = await getServerAuthContext();
  if (!ctx) {
    redirect(`/auth/login?next=${encodeURIComponent(nextPath)}`);
  }
  return ctx;
}

export async function requirePlatformAdminPage(): Promise<ServerAuthContext> {
  const ctx = await requireAuthenticatedPage("/admin");
  if (!ctx.isPlatformAdmin) {
    redirect("/account?error=admin_forbidden");
  }
  return ctx;
}

export interface BusinessPageContext extends ServerAuthContext {
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  membership: UserBusinessMembership;
  business: Tables<"businesses">;
}

/**
 * Ensures the user is authenticated, belongs to `businessId` via an active
 * membership, and optionally holds the `owner` role.
 */
export async function requireBusinessAccessPage(
  businessId: string,
  nextPath: string,
  options?: { requireOwner?: boolean },
): Promise<BusinessPageContext> {
  const validId = uuidSchema.safeParse(businessId);
  if (!validId.success) {
    redirect("/dashboard?error=business_forbidden");
  }

  const ctx = await requireAuthenticatedPage(nextPath);
  const membership = ctx.memberships.find(
    (m) => m.business_id === validId.data && m.is_active,
  );

  if (!membership) {
    redirect("/dashboard?error=business_forbidden");
  }

  if (options?.requireOwner && membership.role !== "owner") {
    redirect(`/dashboard/${validId.data}?error=owner_required`);
  }

  const supabase = await createSupabaseServerClient();
  const { data: business, error } = await supabase
    .from("businesses")
    .select("*")
    .eq("id", validId.data)
    .maybeSingle();

  if (error || !business) {
    redirect("/dashboard?error=business_forbidden");
  }

  return {
    ...ctx,
    supabase,
    membership,
    business,
  };
}

export async function requireApiUser() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    return {
      user: null,
      supabase,
      errorResponse: apiPrivateError("UNAUTHORIZED", "Authentication required.", 401),
    };
  }

  return { user, supabase, errorResponse: null };
}

export async function requireApiBusinessAccess(
  businessId: string,
  options?: { requireOwner?: boolean; requireActiveBusiness?: boolean },
) {
  const validId = uuidSchema.safeParse(businessId);
  if (!validId.success) {
    return {
      user: null,
      supabase: null,
      membership: null,
      business: null,
      errorResponse: apiPrivateError("BAD_REQUEST", "Invalid business identifier.", 400),
    };
  }

  const { user, supabase, errorResponse } = await requireApiUser();
  if (errorResponse || !user) {
    return {
      user: null,
      supabase,
      membership: null,
      business: null,
      errorResponse:
        errorResponse ?? apiPrivateError("UNAUTHORIZED", "Authentication required.", 401),
    };
  }

  const [membershipRes, businessRes] = await Promise.all([
    supabase
      .from("business_members")
      .select("id, business_id, role, display_name, is_active")
      .eq("business_id", validId.data)
      .eq("user_id", user.id)
      .eq("is_active", true)
      .maybeSingle(),
    supabase
      .from("businesses")
      .select("*")
      .eq("id", validId.data)
      .maybeSingle(),
  ]);

  if (
    membershipRes.error ||
    !membershipRes.data ||
    businessRes.error ||
    !businessRes.data
  ) {
    return {
      user: null,
      supabase,
      membership: null,
      business: null,
      errorResponse: apiPrivateError(
        "FORBIDDEN",
        "You do not have access to this business.",
        403,
      ),
    };
  }

  if (options?.requireOwner && membershipRes.data.role !== "owner") {
    return {
      user: null,
      supabase,
      membership: null,
      business: null,
      errorResponse: apiPrivateError(
        "FORBIDDEN",
        "Business owner permissions are required for this action.",
        403,
      ),
    };
  }

  if (
    options?.requireActiveBusiness &&
    businessRes.data.status !== "active"
  ) {
    return {
      user: null,
      supabase,
      membership: null,
      business: null,
      errorResponse: apiPrivateError(
        "FORBIDDEN",
        "This feature is reserved for verified active businesses.",
        403,
      ),
    };
  }

  return {
    user,
    supabase,
    membership: membershipRes.data,
    business: businessRes.data,
    errorResponse: null,
  };
}

export async function requireApiPlatformAdmin() {
  const { user, supabase, errorResponse } = await requireApiUser();
  if (errorResponse || !user) {
    return {
      user: null,
      supabase,
      errorResponse:
        errorResponse ?? apiPrivateError("UNAUTHORIZED", "Authentication required.", 401),
    };
  }

  if (!isUserPlatformAdmin(user)) {
    return {
      user: null,
      supabase,
      errorResponse: apiPrivateError(
        "FORBIDDEN",
        "Platform administrator privileges required.",
        403,
      ),
    };
  }

  return { user, supabase, errorResponse: null };
}
