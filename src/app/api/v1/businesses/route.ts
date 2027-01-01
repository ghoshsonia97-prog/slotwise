import { type NextRequest } from "next/server";
import { apiPrivateError, apiPrivateSuccess } from "@/lib/api-response";
import { isUserEmailVerified, requireApiUser } from "@/lib/auth/guards";
import {
  createRateLimitResponse,
  enforceRateLimits,
  resolveRequiredClientIp,
} from "@/lib/auth/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { attributeBusinessReferral } from "@/lib/subscriptions/referrals";
import { createBusinessSchema } from "@/schemas/business";

const MAX_PENDING_BUSINESSES_PER_OWNER = 3;

const DEFAULT_WEEKLY_HOURS = [
  { day_of_week: 0, is_closed: true, open_time: null, close_time: null },
  { day_of_week: 1, is_closed: false, open_time: "09:00", close_time: "17:00" },
  { day_of_week: 2, is_closed: false, open_time: "09:00", close_time: "17:00" },
  { day_of_week: 3, is_closed: false, open_time: "09:00", close_time: "17:00" },
  { day_of_week: 4, is_closed: false, open_time: "09:00", close_time: "17:00" },
  { day_of_week: 5, is_closed: false, open_time: "09:00", close_time: "17:00" },
  { day_of_week: 6, is_closed: true, open_time: null, close_time: null },
];

const BUSINESS_FIELD_LABELS: Record<string, string> = {
  name: "Business name",
  slug: "Public URL slug",
  categoryId: "Category",
  timezone: "Business timezone",
  description: "Description",
  phone: "Public phone",
  email: "Public contact email",
  addressLine1: "Street address",
  city: "City",
  state: "State",
  postalCode: "Postal code",
  country: "Country",
};

function formatFieldValidationSummary(
  fieldErrors: Record<string, string[] | undefined>,
): string {
  const entries = Object.entries(fieldErrors)
    .filter(([, messages]) => Array.isArray(messages) && messages.length > 0)
    .slice(0, 3)
    .map(([field, messages]) => {
      const label = BUSINESS_FIELD_LABELS[field] ?? field;
      return `${label}: ${messages![0]}`;
    });

  if (entries.length === 0) {
    return "Please review the highlighted fields and try again.";
  }

  return entries.join(" ");
}

export async function POST(request: NextRequest) {
  const { user, supabase, errorResponse } = await requireApiUser();
  if (errorResponse || !user) {
    return (
      errorResponse ??
      apiPrivateError("UNAUTHORIZED", "Authentication required.", 401)
    );
  }

  if (!isUserEmailVerified(user)) {
    return apiPrivateError(
      "FORBIDDEN",
      "Verify your email address before registering a business.",
      403,
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiPrivateError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = createBusinessSchema.safeParse(body);
  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    return apiPrivateError(
      "BAD_REQUEST",
      formatFieldValidationSummary(fieldErrors),
      400,
      { issues: fieldErrors },
    );
  }

  const input = parsed.data;
  const admin = createSupabaseAdminClient();
  const { ipHash, errorResponse: ipErrorResponse } = resolveRequiredClientIp(
    request.headers,
  );
  if (ipErrorResponse || !ipHash) {
    return ipErrorResponse!;
  }

  const rateRules = [
    {
      bucketKey: `biz-create:user-1h:${user.id}`,
      maxHits: 5,
      windowSeconds: 3600,
      message:
        "You have submitted too many business registrations recently. Please wait before registering another.",
    },
    {
      bucketKey: `biz-create:ip-1h:${ipHash}`,
      maxHits: 10,
      windowSeconds: 3600,
      message:
        "Hourly business registration limit reached from your connection. Please try again later.",
    },
  ];

  const rateLimit = await enforceRateLimits(rateRules, { adminClient: admin });
  if (!rateLimit.allowed && rateLimit.response) {
    return rateLimit.response;
  }

  const { count: pendingCount, error: pendingCountError } = await supabase
    .from("businesses")
    .select("id", { count: "exact", head: true })
    .eq("owner_id", user.id)
    .eq("status", "pending_verification");

  if (pendingCountError) {
    return apiPrivateError(
      "INTERNAL_ERROR",
      "Unable to verify existing pending registrations.",
      500,
    );
  }

  if ((pendingCount ?? 0) >= MAX_PENDING_BUSINESSES_PER_OWNER) {
    return createRateLimitResponse(
      `You already have ${MAX_PENDING_BUSINESSES_PER_OWNER} businesses awaiting verification. Please wait for review before registering another.`,
      3600,
    );
  }

  const { data: category, error: catError } = await supabase
    .from("categories")
    .select("id")
    .eq("id", input.categoryId)
    .eq("is_active", true)
    .maybeSingle();

  if (catError || !category) {
    return apiPrivateError(
      "BAD_REQUEST",
      "Selected category is invalid or inactive.",
      400,
      { issues: { categoryId: ["Selected category is invalid or inactive."] } },
    );
  }

  // User-scoped insert; RLS businesses_insert_owner enforces status = 'pending_verification'
  // and is_published = false (DB default), and trigger on_business_created() atomically creates owner membership & business_secrets.
  const { data: business, error: createError } = await supabase
    .from("businesses")
    .insert({
      owner_id: user.id,
      category_id: input.categoryId,
      name: input.name,
      slug: input.slug,
      description: input.description,
      phone: input.phone,
      email: input.email,
      address_line1: input.addressLine1,
      city: input.city,
      state: input.state,
      postal_code: input.postalCode,
      country: input.country,
      timezone: input.timezone,
      status: "pending_verification",
      approved_at: null,
      approved_by: null,
    })
    .select("*")
    .single();

  if (createError) {
    if (
      createError.code === "P0001" &&
      createError.message.includes("PENDING_BUSINESS_LIMIT")
    ) {
      return createRateLimitResponse(
        `You already have ${MAX_PENDING_BUSINESSES_PER_OWNER} businesses awaiting verification. Please wait for review before registering another.`,
        3600,
      );
    }
    if (createError.code === "23505") {
      return apiPrivateError(
        "SLOT_CONFLICT",
        "This business URL slug is already taken. Please choose another.",
        409,
        { field: "slug" },
      );
    }
    return apiPrivateError("INTERNAL_ERROR", "Unable to register business.", 500);
  }

  const { error: hoursError } = await supabase.from("business_hours").insert(
    DEFAULT_WEEKLY_HOURS.map((h) => ({
      business_id: business.id,
      day_of_week: h.day_of_week,
      is_closed: h.is_closed,
      open_time: h.open_time,
      close_time: h.close_time,
    })),
  );

  if (hoursError) {
    // Compensating rollback so partial registrations never persist
    await admin.from("businesses").delete().eq("id", business.id);
    return apiPrivateError(
      "INTERNAL_ERROR",
      "Unable to initialize default business hours. Registration rolled back.",
      500,
    );
  }

  let referralAttribution = {
    submitted: Boolean(input.referralCode),
    attributed: false,
    reason: input.referralCode ? ("not_evaluated" as string) : null,
  };
  if (input.referralCode) {
    const refRes = await attributeBusinessReferral(admin, {
      referralCode: input.referralCode,
      referredBusinessId: business.id,
      referredOwnerId: user.id,
    });
    referralAttribution = {
      submitted: true,
      attributed: refRes.attributed,
      reason: refRes.reason,
    };
  }

  await admin.from("audit_logs").insert({
    business_id: business.id,
    actor_id: user.id,
    action: "business.registered",
    target_type: "business",
    target_id: business.id,
    metadata: {
      slug: business.slug,
      initialStatus: business.status,
      referralAttributed: referralAttribution.attributed,
    },
  });

  return apiPrivateSuccess({ business, referralAttribution }, 201);
}
