"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import {
  ArrowUpRight,
  BellRing,
  CheckCircle2,
  Globe,
  ImagePlus,
  Loader2,
  Lock,
  Palette,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { validateClientMediaFile } from "@/lib/media/image-validation";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { getSupportedTimezones } from "@/lib/constants/timezones";
import {
  SLOT_INTERVAL_VALUES,
  updateBusinessSettingsSchema,
  type UpdateBusinessSettingsFormValues,
  type UpdateBusinessSettingsInput,
} from "@/schemas/business";
import type { Tables } from "@/types/database";

export interface StorefrontBrandingGate {
  hasEntitlement: boolean;
  enforcePlanLimits: boolean;
  currentPlanName: string;
  requiredPlanName: string;
  upgradeHref: string;
}

interface BusinessSettingsFormProps {
  business: Tables<"businesses">;
  categories: Pick<Tables<"categories">, "id" | "name" | "slug">[];
  isOwner: boolean;
  brandingGate?: StorefrontBrandingGate;
}

const PROFILE_FIELDS = new Set<keyof UpdateBusinessSettingsFormValues>([
  "name",
  "categoryId",
  "timezone",
  "description",
  "phone",
  "email",
  "addressLine1",
  "city",
  "state",
  "postalCode",
  "country",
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
  "brandColor",
  "storefrontTagline",
  "storefrontLayout",
]);

export function BusinessSettingsForm({
  business,
  categories,
  isOwner,
  brandingGate,
}: BusinessSettingsFormProps) {
  const router = useRouter();
  const { toast } = useToast();
  const isVerified = business.status === "active";
  const canEditProfile =
    isOwner &&
    (business.status === "pending_verification" || business.status === "active");
  const canEditPolicies = isOwner && isVerified;
  const hasBrandingEntitlement = brandingGate?.hasEntitlement ?? true;
  const isBrandingLocked = Boolean(
    brandingGate && brandingGate.enforcePlanLimits && !brandingGate.hasEntitlement,
  );

  const supportedTimezones = getSupportedTimezones();
  const timezones =
    business.timezone && !supportedTimezones.includes(business.timezone)
      ? [business.timezone, ...supportedTimezones]
      : supportedTimezones;

  const [serverError, setServerError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [logoUrl, setLogoUrl] = useState<string | null>(business.logo_url);
  const [coverUrl, setCoverUrl] = useState<string | null>(
    business.cover_image_url,
  );
  const [uploadingKind, setUploadingKind] = useState<"logo" | "cover" | null>(
    null,
  );
  const [mediaMessage, setMediaMessage] = useState<string | null>(null);
  const [pendingPublished, setPendingPublished] = useState<boolean>(
    Boolean(business.is_published),
  );

  async function handleMediaUpload(kind: "logo" | "cover", file: File | null) {
    if (!file || !canEditProfile) return;
    setServerError(null);
    setMediaMessage(null);

    const clientValidationError = validateClientMediaFile(file);
    if (clientValidationError) {
      setServerError(clientValidationError);
      toast({
        title: "Invalid image",
        description: clientValidationError,
        variant: "error",
      });
      return;
    }

    setUploadingKind(kind);

    const formData = new FormData();
    formData.append("kind", kind);
    formData.append("file", file);

    try {
      const response = await fetch(`/api/v1/businesses/${business.id}/media`, {
        method: "POST",
        body: formData,
      });
      const json = await response.json().catch(() => null);
      if (!response.ok) {
        const msg = json?.error?.message ?? "Unable to upload image.";
        setServerError(msg);
        toast({ title: "Upload failed", description: msg, variant: "error" });
        return;
      }
      if (kind === "logo") {
        setLogoUrl(json.data.url);
      } else {
        setCoverUrl(json.data.url);
      }
      const msg =
        kind === "logo" ? "Business logo updated." : "Cover image updated.";
      setMediaMessage(msg);
      toast({ title: "Media updated", description: msg, variant: "success" });
      router.refresh();
    } catch {
      setServerError("Network error while uploading image.");
    } finally {
      setUploadingKind(null);
    }
  }

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<
    UpdateBusinessSettingsFormValues,
    unknown,
    UpdateBusinessSettingsInput
  >({
    resolver: zodResolver(updateBusinessSettingsSchema),
    defaultValues: {
      name: business.name,
      categoryId: business.category_id ?? categories[0]?.id ?? "",
      timezone: business.timezone || "UTC",
      description: business.description ?? "",
      phone: business.phone ?? "",
      email: business.email ?? "",
      addressLine1: business.address_line1 ?? "",
      city: business.city ?? "",
      state: business.state ?? "",
      postalCode: business.postal_code ?? "",
      country: business.country ?? "US",
      slotIntervalMinutes: business.slot_interval_minutes,
      minBookingNoticeMinutes: business.min_booking_notice_minutes,
      maxBookingAdvanceDays: business.max_booking_advance_days,
      cancellationCutoffMinutes: business.cancellation_cutoff_minutes,
      checkinWindowBeforeMinutes: business.checkin_window_before_minutes,
      checkinGraceAfterMinutes: business.checkin_grace_after_minutes,
      walkInQueueEnabled: business.walk_in_queue_enabled,
      prioritizeCheckedInAppointments:
        business.prioritize_checked_in_appointments,
      maxDailyQueueSize:
        business.max_daily_queue_size === null
          ? ""
          : String(business.max_daily_queue_size),
      requireAccountForBooking: business.require_account_for_booking,
      autoConfirmBookings: business.auto_confirm_bookings,
      isPublished: Boolean(business.is_published),
      notifyOwnerNewBooking: business.notify_owner_new_booking,
      notifyOwnerCancellation: business.notify_owner_cancellation,
      notifyOwnerPendingRequest: business.notify_owner_pending_request,
      notifyOwnerUpcomingReminder: business.notify_owner_upcoming_reminder,
      sendCustomer24hReminder: business.send_customer_24h_reminder,
      sendCustomer1hReminder: business.send_customer_1h_reminder,
      brandColor: business.brand_color ?? "#4338CA",
      storefrontTagline: business.storefront_tagline ?? "",
      storefrontLayout: business.storefront_layout ?? "classic",
    },
  });

  const savedPublished = Boolean(business.is_published);
  const isPublishedField = register("isPublished", {
    onChange: (event) => {
      setPendingPublished(Boolean((event.target as HTMLInputElement).checked));
    },
  });

  async function onSubmit(values: UpdateBusinessSettingsInput) {
    setServerError(null);
    setSaveSuccess(null);

    const basePayload = canEditPolicies
      ? { ...values }
      : {
          name: values.name,
          categoryId: values.categoryId,
          timezone: values.timezone,
          description: values.description,
          phone: values.phone,
          email: values.email,
          addressLine1: values.addressLine1,
          city: values.city,
          state: values.state,
          postalCode: values.postalCode,
          country: values.country,
          brandColor: values.brandColor,
          storefrontTagline: values.storefrontTagline,
          storefrontLayout: values.storefrontLayout,
        };

    // Never overwrite or reject unrelated settings saves when branding is plan-gated
    const payload = { ...basePayload };
    if (isBrandingLocked) {
      delete payload.brandColor;
      delete payload.storefrontTagline;
      delete payload.storefrontLayout;
    }

    let response: Response;
    try {
      response = await fetch(`/api/v1/businesses/${business.id}/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch {
      setServerError("Network error while saving business settings.");
      return;
    }

    const json = await response.json().catch(() => null);
    if (!response.ok) {
      const issues = json?.error?.details?.issues as
        | Record<string, string[] | undefined>
        | undefined;
      if (issues && typeof issues === "object") {
        for (const [field, messages] of Object.entries(issues)) {
          if (
            PROFILE_FIELDS.has(field as keyof UpdateBusinessSettingsFormValues) &&
            Array.isArray(messages) &&
            messages.length > 0 &&
            typeof messages[0] === "string"
          ) {
            setError(field as keyof UpdateBusinessSettingsFormValues, {
              type: "server",
              message: messages[0],
            });
          }
        }
      }
      const msg =
        json?.error?.message ?? "Unable to save business settings.";
      setServerError(msg);
      toast({ title: "Save failed", description: msg, variant: "error" });
      return;
    }

    setSaveSuccess("Business profile updated.");
    toast({
      title: "Settings saved",
      description: "Business profile and policies updated.",
      variant: "success",
    });
    router.refresh();
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-6">
      {serverError && (
        <div
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {serverError}
        </div>
      )}

      {saveSuccess && (
        <p
          role="status"
          className="flex items-center gap-2 rounded-md border border-primary/25 bg-accent px-4 py-3 text-sm text-foreground"
        >
          <CheckCircle2 className="h-4 w-4 text-primary" />
          {saveSuccess}
        </p>
      )}

      <Card className="border-border bg-card">
        <CardHeader>
          <CardTitle className="text-lg font-semibold">
            Storefront Branding (Logo &amp; Cover Image)
          </CardTitle>
          <CardDescription>
            Upload PNG, JPEG, or WebP images (up to 2 MB) for your public
            storefront.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6 sm:grid-cols-2">
          <div className="space-y-3">
            <Label htmlFor="upload-logo">Business Logo</Label>
            <div className="flex items-center gap-4">
              {logoUrl ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={logoUrl}
                  alt={`${business.name} logo`}
                  className="h-14 w-14 rounded-md border border-border object-cover"
                />
              ) : (
                <div className="flex h-14 w-14 items-center justify-center rounded-md border border-dashed border-border bg-muted/40 text-muted-foreground">
                  <ImagePlus className="h-5 w-5" />
                </div>
              )}
              <Input
                id="upload-logo"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                disabled={!canEditProfile || uploadingKind !== null}
                onChange={(e) => {
                  const chosenFile = e.target.files?.[0] ?? null;
                  e.currentTarget.value = "";
                  void handleMediaUpload("logo", chosenFile);
                }}
              />
            </div>
          </div>

          <div className="space-y-3">
            <Label htmlFor="upload-cover">Cover Image</Label>
            <div className="flex items-center gap-4">
              {coverUrl ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={coverUrl}
                  alt={`${business.name} cover`}
                  className="h-14 w-24 rounded-md border border-border object-cover"
                />
              ) : (
                <div className="flex h-14 w-24 items-center justify-center rounded-md border border-dashed border-border bg-muted/40 text-muted-foreground">
                  <ImagePlus className="h-5 w-5" />
                </div>
              )}
              <Input
                id="upload-cover"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                disabled={!canEditProfile || uploadingKind !== null}
                onChange={(e) => {
                  const chosenFile = e.target.files?.[0] ?? null;
                  e.currentTarget.value = "";
                  void handleMediaUpload("cover", chosenFile);
                }}
              />
            </div>
          </div>

          {uploadingKind && (
            <p className="text-xs text-muted-foreground sm:col-span-2">
              Uploading {uploadingKind} image...
            </p>
          )}
          {mediaMessage && (
            <p className="text-xs font-medium text-primary sm:col-span-2">
              {mediaMessage}
            </p>
          )}
        </CardContent>
      </Card>

      <Card className="border-border bg-card">
        <CardHeader>
          <CardTitle className="text-lg font-semibold">
            Business Profile
          </CardTitle>
          <CardDescription>
            Update public contact details, location, category, and operating
            timezone.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="settings-name">Business name</Label>
              <Input
                id="settings-name"
                type="text"
                disabled={!canEditProfile}
                {...register("name")}
              />
              {errors.name && (
                <p className="text-xs text-destructive">{errors.name.message}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="settings-slug">Public URL slug</Label>
              <Input
                id="settings-slug"
                type="text"
                value={`/b/${business.slug}`}
                disabled
                className="bg-muted/60 font-mono text-sm"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="settings-category">Category</Label>
              <select
                id="settings-category"
                disabled={!canEditProfile}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
                {...register("categoryId")}
              >
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </select>
              {errors.categoryId && (
                <p className="text-xs text-destructive">
                  {errors.categoryId.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="settings-timezone">Business timezone</Label>
              <select
                id="settings-timezone"
                disabled={!canEditProfile}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
                {...register("timezone")}
              >
                {timezones.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
              {errors.timezone && (
                <p className="text-xs text-destructive">
                  {errors.timezone.message}
                </p>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="settings-description">Description</Label>
            <Textarea
              id="settings-description"
              rows={3}
              disabled={!canEditProfile}
              {...register("description")}
            />
            {errors.description && (
              <p className="text-xs text-destructive">
                {errors.description.message}
              </p>
            )}
          </div>

          <div className="space-y-4 rounded-lg border border-border bg-muted/25 p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Palette className="h-4 w-4 text-primary" aria-hidden="true" />
                  <p className="text-sm font-medium text-foreground">
                    Storefront Branding
                  </p>
                  {brandingGate && !hasBrandingEntitlement && (
                    <Badge
                      variant="outline"
                      className="border-primary/25 bg-accent text-accent-foreground text-[11px]"
                    >
                      Requires {brandingGate.requiredPlanName}
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  Customize the accent color, tagline, and header layout shown on your
                  public booking storefront (<span className="font-mono">/b/{business.slug}</span>).
                </p>
              </div>

              {brandingGate && !hasBrandingEntitlement && isOwner && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  asChild
                >
                  <Link href={brandingGate.upgradeHref}>
                    Upgrade to {brandingGate.requiredPlanName}
                    <ArrowUpRight className="ml-1.5 h-3.5 w-3.5" />
                  </Link>
                </Button>
              )}
            </div>

            {brandingGate && !hasBrandingEntitlement && (
              <div
                className={`rounded-md border px-3 py-2 text-xs ${
                  isBrandingLocked
                    ? "border-amber-200 bg-amber-50 text-amber-900"
                    : "border-border bg-background text-muted-foreground"
                }`}
              >
                {isBrandingLocked ? (
                  <>
                    <span className="font-medium">
                      Locked on {brandingGate.currentPlanName}:
                    </span>{" "}
                    Upgrade to {brandingGate.requiredPlanName} to modify custom branding.
                    Any previously saved branding settings remain preserved safely.
                  </>
                ) : (
                  <>
                    Included in {brandingGate.requiredPlanName}+ once plan limit
                    enforcement is enabled. Your workspace is on{" "}
                    <span className="font-medium text-foreground">
                      {brandingGate.currentPlanName}
                    </span>
                    .
                  </>
                )}
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="settings-brand-color">Storefront Accent (#RRGGBB)</Label>
                <Input
                  id="settings-brand-color"
                  type="text"
                  placeholder="#4338CA"
                  maxLength={7}
                  disabled={!canEditProfile || isBrandingLocked}
                  {...register("brandColor")}
                />
                {errors.brandColor && (
                  <p className="text-xs text-destructive">
                    {errors.brandColor.message}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="settings-tagline">Storefront Tagline</Label>
                <Input
                  id="settings-tagline"
                  type="text"
                  placeholder="Precision studio care & appointments"
                  maxLength={120}
                  disabled={!canEditProfile || isBrandingLocked}
                  {...register("storefrontTagline")}
                />
                {errors.storefrontTagline && (
                  <p className="text-xs text-destructive">
                    {errors.storefrontTagline.message}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="settings-layout">Storefront Layout</Label>
                <select
                  id="settings-layout"
                  disabled={!canEditProfile || isBrandingLocked}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
                  {...register("storefrontLayout")}
                >
                  <option value="classic">Classic Banner</option>
                  <option value="compact">Compact Header</option>
                </select>
              </div>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="settings-email">Public contact email</Label>
              <Input
                id="settings-email"
                type="email"
                disabled={!canEditProfile}
                {...register("email")}
              />
              {errors.email && (
                <p className="text-xs text-destructive">
                  {errors.email.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="settings-phone">Public phone</Label>
              <Input
                id="settings-phone"
                type="tel"
                disabled={!canEditProfile}
                {...register("phone")}
              />
              {errors.phone && (
                <p className="text-xs text-destructive">
                  {errors.phone.message}
                </p>
              )}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="settings-address">Street address</Label>
              <Input
                id="settings-address"
                type="text"
                disabled={!canEditProfile}
                {...register("addressLine1")}
              />
              {errors.addressLine1 && (
                <p className="text-xs text-destructive">
                  {errors.addressLine1.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="settings-city">City</Label>
              <Input
                id="settings-city"
                type="text"
                disabled={!canEditProfile}
                {...register("city")}
              />
              {errors.city && (
                <p className="text-xs text-destructive">{errors.city.message}</p>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="settings-state">State</Label>
                <Input
                  id="settings-state"
                  type="text"
                  disabled={!canEditProfile}
                  {...register("state")}
                />
                {errors.state && (
                  <p className="text-xs text-destructive">
                    {errors.state.message}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="settings-postal">Postal</Label>
                <Input
                  id="settings-postal"
                  type="text"
                  disabled={!canEditProfile}
                  {...register("postalCode")}
                />
                {errors.postalCode && (
                  <p className="text-xs text-destructive">
                    {errors.postalCode.message}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="settings-country">Country</Label>
                <Input
                  id="settings-country"
                  type="text"
                  maxLength={2}
                  disabled={!canEditProfile}
                  {...register("country")}
                />
                {errors.country && (
                  <p className="text-xs text-destructive">
                    {errors.country.message}
                  </p>
                )}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="border-border bg-card">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-lg font-semibold">
                <Globe className="h-4 w-4 text-primary" />
                Marketplace &amp; Storefront Visibility
              </CardTitle>
              <CardDescription>
                Control whether your verified storefront (/b/{business.slug})
                is publicly listed and accepting new online bookings.
              </CardDescription>
            </div>
            {!isVerified ? (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                <Lock className="h-3.5 w-3.5" />
                Verified businesses only
              </span>
            ) : (
              <Badge
                variant="outline"
                className={
                  savedPublished
                    ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
                    : "border-border bg-muted text-muted-foreground"
                }
              >
                {savedPublished
                  ? "Live on marketplace"
                  : "Unpublished (hidden)"}
              </Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <label className="flex items-start gap-3 rounded-lg border border-border bg-background/60 p-3.5 text-sm">
            <input
              id="settings-is-published"
              type="checkbox"
              disabled={!canEditPolicies}
              className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
              {...isPublishedField}
            />
            <div className="space-y-1">
              <span className="font-medium text-foreground">
                Publish storefront to the Slotwise marketplace
              </span>
              <p className="text-xs text-muted-foreground">
                {!isVerified
                  ? "Platform verification is required before you can publish your business. Newly verified businesses remain unpublished until you turn this on."
                  : "Unpublishing hides your business from public directory search and pauses new online bookings. Existing appointments, booking passes, reminders, and dashboard tools continue working."}
              </p>
              {isVerified && pendingPublished !== savedPublished && (
                <p className="text-xs font-medium text-primary">
                  Unsaved visibility change — click Save Visibility or Save
                  Business Profile to apply.
                </p>
              )}
              {errors.isPublished && (
                <p className="text-xs text-destructive">
                  {errors.isPublished.message}
                </p>
              )}
            </div>
          </label>
        </CardContent>
        {canEditPolicies && (
          <CardFooter className="border-t border-border pt-4">
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={isSubmitting}
            >
              {isSubmitting ? "Saving..." : "Save Visibility"}
            </Button>
          </CardFooter>
        )}
      </Card>

      <Card className="border-border bg-card">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-lg font-semibold">
                Booking &amp; Queue Policies
              </CardTitle>
              <CardDescription>
                Scheduling windows, check-in rules, and walk-in queue settings.
              </CardDescription>
            </div>
            {!isVerified && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900">
                <Lock className="h-3.5 w-3.5" />
                Verified businesses only
              </span>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="policy-interval">Slot interval (min)</Label>
              <select
                id="policy-interval"
                disabled={!canEditPolicies}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs disabled:opacity-60"
                {...register("slotIntervalMinutes")}
              >
                {SLOT_INTERVAL_VALUES.map((val) => (
                  <option key={val} value={val}>
                    {val} minutes
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="policy-notice">Min booking notice (min)</Label>
              <Input
                id="policy-notice"
                type="number"
                disabled={!canEditPolicies}
                {...register("minBookingNoticeMinutes")}
              />
              {errors.minBookingNoticeMinutes && (
                <p className="text-xs text-destructive">
                  {errors.minBookingNoticeMinutes.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="policy-advance">Max advance days</Label>
              <Input
                id="policy-advance"
                type="number"
                disabled={!canEditPolicies}
                {...register("maxBookingAdvanceDays")}
              />
              {errors.maxBookingAdvanceDays && (
                <p className="text-xs text-destructive">
                  {errors.maxBookingAdvanceDays.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="policy-cancel">Cancellation cutoff (min)</Label>
              <Input
                id="policy-cancel"
                type="number"
                disabled={!canEditPolicies}
                {...register("cancellationCutoffMinutes")}
              />
              {errors.cancellationCutoffMinutes && (
                <p className="text-xs text-destructive">
                  {errors.cancellationCutoffMinutes.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="policy-checkin-before">
                Check-in window before (min)
              </Label>
              <Input
                id="policy-checkin-before"
                type="number"
                disabled={!canEditPolicies}
                {...register("checkinWindowBeforeMinutes")}
              />
              {errors.checkinWindowBeforeMinutes && (
                <p className="text-xs text-destructive">
                  {errors.checkinWindowBeforeMinutes.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="policy-queue-size">
                Max daily queue size (optional)
              </Label>
              <Input
                id="policy-queue-size"
                type="number"
                placeholder="Unlimited"
                disabled={!canEditPolicies}
                {...register("maxDailyQueueSize")}
              />
              {errors.maxDailyQueueSize && (
                <p className="text-xs text-destructive">
                  {errors.maxDailyQueueSize.message}
                </p>
              )}
            </div>
          </div>

          <div className="grid gap-3 pt-2 sm:grid-cols-2">
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                disabled={!canEditPolicies}
                className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                {...register("autoConfirmBookings")}
              />
              <span className="text-foreground">
                Auto-confirm online bookings (uncheck to review as requests)
              </span>
            </label>

            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                disabled={!canEditPolicies}
                className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                {...register("requireAccountForBooking")}
              />
              <span className="text-foreground">
                Require customer account to book
              </span>
            </label>

            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                disabled={!canEditPolicies}
                className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                {...register("walkInQueueEnabled")}
              />
              <span className="text-foreground">Enable walk-in queue</span>
            </label>

            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                disabled={!canEditPolicies}
                className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                {...register("prioritizeCheckedInAppointments")}
              />
              <span className="text-foreground">
                Prioritize checked-in bookings
              </span>
            </label>
          </div>
        </CardContent>
      </Card>

      <Card className="border-border bg-card">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-lg font-semibold">
                <BellRing className="h-4 w-4 text-primary" />
                Email Notifications &amp; Reminders
              </CardTitle>
              <CardDescription>
                Control owner alert emails and automated customer appointment
                reminders. Transactional confirmations and cancellation notices
                are always sent cleanly without exposing customer lists.
              </CardDescription>
            </div>
            {!isVerified && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                <Lock className="h-3.5 w-3.5" />
                Verified businesses only
              </span>
            )}
          </div>
        </CardHeader>
        <CardContent className="grid gap-6 sm:grid-cols-2">
          <div className="space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Business Owner Email Alerts
            </p>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                disabled={!canEditPolicies}
                className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                {...register("notifyOwnerNewBooking")}
              />
              <span className="text-foreground">
                Notify owner when a confirmed booking is created
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                disabled={!canEditPolicies}
                className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                {...register("notifyOwnerPendingRequest")}
              />
              <span className="text-foreground">
                Notify owner when a pending request requires approval
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                disabled={!canEditPolicies}
                className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                {...register("notifyOwnerCancellation")}
              />
              <span className="text-foreground">
                Notify owner when a booking is cancelled
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                disabled={!canEditPolicies}
                className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                {...register("notifyOwnerUpcomingReminder")}
              />
              <span className="text-foreground">
                Send owner alert before approaching appointments
              </span>
            </label>
          </div>

          <div className="space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Automated Customer Reminders
            </p>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                disabled={!canEditPolicies}
                className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                {...register("sendCustomer24hReminder")}
              />
              <span className="text-foreground">
                Send automatic reminder 24 hours before appointment
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                disabled={!canEditPolicies}
                className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
                {...register("sendCustomer1hReminder")}
              />
              <span className="text-foreground">
                Send optional reminder 1 hour before appointment
              </span>
            </label>
          </div>
        </CardContent>
        <CardFooter className="border-t border-border pt-4">
          {canEditProfile ? (
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Saving...
                </>
              ) : (
                "Save Business Profile"
              )}
            </Button>
          ) : (
            <p className="text-xs text-muted-foreground">
              {isOwner
                ? "Editing is disabled while this business is suspended or archived."
                : "Only business owners can modify business profile settings."}
            </p>
          )}
        </CardFooter>
      </Card>
    </form>
  );
}
