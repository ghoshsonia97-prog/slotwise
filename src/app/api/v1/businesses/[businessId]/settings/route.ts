import type { NextRequest } from "next/server";
import {
  apiPrivateError,
  apiPrivateSuccess,
  formatFieldValidationSummary,
} from "@/lib/api-response";
import { requireApiBusinessAccess } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { loadBusinessSubscriptionOverview } from "@/lib/subscriptions/entitlements";
import { updateBusinessSettingsSchema } from "@/schemas/business";

const SETTINGS_FIELD_LABELS: Record<string, string> = {
  name: "Business name",
  categoryId: "Category",
  timezone: "Timezone",
  description: "Description",
  phone: "Phone",
  email: "Contact email",
  addressLine1: "Street address",
  city: "City",
  state: "State",
  postalCode: "Postal code",
  country: "Country",
  slotIntervalMinutes: "Slot interval",
  minBookingNoticeMinutes: "Minimum booking notice",
  maxBookingAdvanceDays: "Max advance booking days",
  cancellationCutoffMinutes: "Cancellation cutoff",
  checkinWindowBeforeMinutes: "Check-in window",
  checkinGraceAfterMinutes: "Check-in grace period",
  maxDailyQueueSize: "Max daily queue size",
  autoConfirmBookings: "Auto-confirm bookings",
  isPublished: "Marketplace visibility",
  notifyOwnerNewBooking: "Owner new booking alerts",
  notifyOwnerCancellation: "Owner cancellation alerts",
  notifyOwnerPendingRequest: "Owner pending request alerts",
  notifyOwnerUpcomingReminder: "Owner upcoming reminders",
  sendCustomer24hReminder: "Customer 24h reminders",
  sendCustomer1hReminder: "Customer 1h reminders",
  brandColor: "Brand accent color",
  storefrontTagline: "Storefront tagline",
  storefrontLayout: "Storefront layout",
};

const POLICY_INPUT_KEYS = [
  "slotIntervalMinutes",
  "minBookingNoticeMinutes",
  "maxBookingAdvanceDays",
  "cancellationCutoffMinutes",
  "checkinWindowBeforeMinutes",
  "checkinGraceAfterMinutes",
  "walkInQueueEnabled",
  "prioritizeCheckedInAppointments",
  "maxDailyQueueSize",
  "requireAccountForBooking",
  "autoConfirmBookings",
  "isPublished",
  "notifyOwnerNewBooking",
  "notifyOwnerCancellation",
  "notifyOwnerPendingRequest",
  "notifyOwnerUpcomingReminder",
  "sendCustomer24hReminder",
  "sendCustomer1hReminder",
] as const;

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

  const [hoursRes, closuresRes, categoriesRes] = await Promise.all([
    supabase
      .from("business_hours")
      .select("id, day_of_week, is_closed, open_time, close_time")
      .eq("business_id", business.id)
      .order("day_of_week", { ascending: true }),
    supabase
      .from("business_closures")
      .select("id, closure_date, reason, created_at")
      .eq("business_id", business.id)
      .order("closure_date", { ascending: true }),
    supabase
      .from("categories")
      .select("id, name, slug")
      .eq("is_active", true)
      .order("sort_order", { ascending: true }),
  ]);

  if (hoursRes.error || closuresRes.error || categoriesRes.error) {
    return apiPrivateError(
      "INTERNAL_ERROR",
      "Unable to load business settings.",
      500,
    );
  }

  return apiPrivateSuccess({
    business,
    membership,
    hours: hoursRes.data ?? [],
    closures: closuresRes.data ?? [],
    categories: categoriesRes.data ?? [],
  });
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ businessId: string }> },
) {
  const { businessId } = await context.params;
  const { user, supabase, business, errorResponse } =
    await requireApiBusinessAccess(businessId, { requireOwner: true });
  if (errorResponse || !supabase || !business || !user) {
    return errorResponse!;
  }

  if (business.status === "suspended" || business.status === "archived") {
    return apiPrivateError(
      "FORBIDDEN",
      `Business settings cannot be modified while status is ${business.status}.`,
      403,
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiPrivateError("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = updateBusinessSettingsSchema.safeParse(body);
  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    return apiPrivateError(
      "BAD_REQUEST",
      formatFieldValidationSummary(fieldErrors, SETTINGS_FIELD_LABELS),
      400,
      { issues: fieldErrors },
    );
  }

  const input = parsed.data;
  const hasPolicyUpdates = POLICY_INPUT_KEYS.some(
    (key) => input[key] !== undefined,
  );

  if (hasPolicyUpdates && business.status !== "active") {
    return apiPrivateError(
      "FORBIDDEN",
      "Booking, marketplace visibility, and queue policy settings are reserved for verified active businesses.",
      403,
    );
  }

  const admin = createSupabaseAdminClient();
  const hasBrandingUpdates =
    input.brandColor !== undefined ||
    input.storefrontTagline !== undefined ||
    input.storefrontLayout !== undefined;
  const hasReminderEnablement =
    input.sendCustomer24hReminder === true ||
    input.sendCustomer1hReminder === true ||
    input.notifyOwnerUpcomingReminder === true;

  if (hasBrandingUpdates || hasReminderEnablement) {
    const overview = await loadBusinessSubscriptionOverview(
      admin,
      business.id,
      business.owner_id,
      business.timezone,
    );
    if (
      hasBrandingUpdates &&
      overview.schemaReady &&
      overview.settings.enforce_plan_limits &&
      !overview.entitlements.custom_branding
    ) {
      return apiPrivateError(
        "POLICY_VIOLATION",
        "Custom storefront branding requires a Professional or higher subscription plan.",
        403,
      );
    }
    if (
      hasReminderEnablement &&
      overview.schemaReady &&
      overview.settings.enforce_plan_limits &&
      !overview.entitlements.automated_reminders
    ) {
      return apiPrivateError(
        "POLICY_VIOLATION",
        "Automated appointment reminder emails require a Professional or higher subscription plan.",
        403,
      );
    }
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

  const updatePayload = {
    name: input.name,
    category_id: input.categoryId,
    timezone: input.timezone,
    description: input.description,
    phone: input.phone,
    email: input.email,
    address_line1: input.addressLine1,
    city: input.city,
    state: input.state,
    postal_code: input.postalCode,
    country: input.country,
    ...(input.brandColor !== undefined ? { brand_color: input.brandColor } : {}),
    ...(input.storefrontTagline !== undefined
      ? { storefront_tagline: input.storefrontTagline }
      : {}),
    ...(input.storefrontLayout !== undefined
      ? { storefront_layout: input.storefrontLayout }
      : {}),
    ...(business.status === "active"
      ? {
          ...(input.slotIntervalMinutes !== undefined
            ? { slot_interval_minutes: input.slotIntervalMinutes }
            : {}),
          ...(input.minBookingNoticeMinutes !== undefined
            ? { min_booking_notice_minutes: input.minBookingNoticeMinutes }
            : {}),
          ...(input.maxBookingAdvanceDays !== undefined
            ? { max_booking_advance_days: input.maxBookingAdvanceDays }
            : {}),
          ...(input.cancellationCutoffMinutes !== undefined
            ? { cancellation_cutoff_minutes: input.cancellationCutoffMinutes }
            : {}),
          ...(input.checkinWindowBeforeMinutes !== undefined
            ? { checkin_window_before_minutes: input.checkinWindowBeforeMinutes }
            : {}),
          ...(input.checkinGraceAfterMinutes !== undefined
            ? { checkin_grace_after_minutes: input.checkinGraceAfterMinutes }
            : {}),
          ...(input.walkInQueueEnabled !== undefined
            ? { walk_in_queue_enabled: input.walkInQueueEnabled }
            : {}),
          ...(input.prioritizeCheckedInAppointments !== undefined
            ? {
                prioritize_checked_in_appointments:
                  input.prioritizeCheckedInAppointments,
              }
            : {}),
          ...(input.maxDailyQueueSize !== undefined
            ? { max_daily_queue_size: input.maxDailyQueueSize }
            : {}),
          ...(input.requireAccountForBooking !== undefined
            ? { require_account_for_booking: input.requireAccountForBooking }
            : {}),
          ...(input.autoConfirmBookings !== undefined
            ? { auto_confirm_bookings: input.autoConfirmBookings }
            : {}),
          ...(input.isPublished !== undefined
            ? { is_published: input.isPublished }
            : {}),
          ...(input.notifyOwnerNewBooking !== undefined
            ? { notify_owner_new_booking: input.notifyOwnerNewBooking }
            : {}),
          ...(input.notifyOwnerCancellation !== undefined
            ? { notify_owner_cancellation: input.notifyOwnerCancellation }
            : {}),
          ...(input.notifyOwnerPendingRequest !== undefined
            ? { notify_owner_pending_request: input.notifyOwnerPendingRequest }
            : {}),
          ...(input.notifyOwnerUpcomingReminder !== undefined
            ? {
                notify_owner_upcoming_reminder:
                  input.notifyOwnerUpcomingReminder,
              }
            : {}),
          ...(input.sendCustomer24hReminder !== undefined
            ? { send_customer_24h_reminder: input.sendCustomer24hReminder }
            : {}),
          ...(input.sendCustomer1hReminder !== undefined
            ? { send_customer_1h_reminder: input.sendCustomer1hReminder }
            : {}),
        }
      : {}),
  };

  let { data: updatedBusiness, error: updateError } = await supabase
    .from("businesses")
    .update(updatePayload)
    .eq("id", business.id)
    .select("*")
    .single();

  if (updateError?.code === "42703") {
    const fallbackPayload = { ...updatePayload };
    delete (fallbackPayload as Record<string, unknown>).brand_color;
    delete (fallbackPayload as Record<string, unknown>).storefront_tagline;
    delete (fallbackPayload as Record<string, unknown>).storefront_layout;
    const fallback = await supabase
      .from("businesses")
      .update(fallbackPayload)
      .eq("id", business.id)
      .select("*")
      .single();
    updatedBusiness = fallback.data;
    updateError = fallback.error;
  }

  if (updateError) {
    return apiPrivateError(
      "INTERNAL_ERROR",
      "Unable to save business profile changes.",
      500,
    );
  }

  await admin.from("audit_logs").insert({
    business_id: business.id,
    actor_id: user.id,
    action: "business.profile_updated",
    target_type: "business",
    target_id: business.id,
    metadata: {
      updatedPolicies: hasPolicyUpdates,
      status: business.status,
      ...(input.isPublished !== undefined
        ? {
            isPublishedUpdated: true,
            isPublished: input.isPublished,
          }
        : {}),
    },
  });

  return apiPrivateSuccess({ business: updatedBusiness });
}
