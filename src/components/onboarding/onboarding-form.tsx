"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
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
import { getSupportedTimezones } from "@/lib/constants/timezones";
import {
  createBusinessSchema,
  type CreateBusinessFormValues,
  type CreateBusinessInput,
} from "@/schemas/business";
import type { PublicPlanSlug } from "@/lib/subscriptions/ui-helpers";
import type { SubscriptionBillingInterval, Tables } from "@/types/database";

interface OnboardingFormProps {
  categories: Pick<Tables<"categories">, "id" | "name" | "slug">[];
  defaultEmail: string;
  defaultTimezone: string;
  isEmailVerified: boolean;
  defaultReferralCode?: string | null;
  selectedPlan?: PublicPlanSlug | null;
  selectedInterval?: SubscriptionBillingInterval;
}

function toSlug(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

const ONBOARDING_FIELDS = new Set<keyof CreateBusinessFormValues>([
  "name",
  "slug",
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
  "referralCode",
]);

export function OnboardingForm({
  categories,
  defaultEmail,
  defaultTimezone,
  isEmailVerified,
  defaultReferralCode,
  selectedPlan,
  selectedInterval = "monthly",
}: OnboardingFormProps) {
  const router = useRouter();
  const supportedTimezones = getSupportedTimezones();
  const timezones =
    defaultTimezone && !supportedTimezones.includes(defaultTimezone)
      ? [defaultTimezone, ...supportedTimezones]
      : supportedTimezones;
  const [slugEditedManually, setSlugEditedManually] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [createdBusiness, setCreatedBusiness] = useState<{
    id: string;
    name: string;
    slug: string;
    referralAttribution?: {
      submitted: boolean;
      attributed: boolean;
      reason: string | null;
    };
  } | null>(null);

  const {
    register,
    handleSubmit,
    setValue,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<CreateBusinessFormValues, unknown, CreateBusinessInput>({
    resolver: zodResolver(createBusinessSchema),
    defaultValues: {
      name: "",
      slug: "",
      categoryId: categories[0]?.id ?? "",
      timezone: defaultTimezone || "UTC",
      description: "",
      phone: "",
      email: defaultEmail,
      addressLine1: "",
      city: "",
      state: "",
      postalCode: "",
      country: "US",
      referralCode: defaultReferralCode ?? "",
    },
  });

  async function onSubmit(values: CreateBusinessInput) {
    setServerError(null);

    let response: Response;
    try {
      response = await fetch("/api/v1/businesses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
    } catch {
      setServerError("Network error while submitting your registration. Please try again.");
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
            ONBOARDING_FIELDS.has(field as keyof CreateBusinessFormValues) &&
            Array.isArray(messages) &&
            messages.length > 0 &&
            typeof messages[0] === "string"
          ) {
            setError(field as keyof CreateBusinessFormValues, {
              type: "server",
              message: messages[0],
            });
          }
        }
      }

      if (response.status === 409) {
        setError("slug", {
          type: "server",
          message:
            json?.error?.message ?? "This business URL slug is already taken.",
        });
      }
      setServerError(
        json?.error?.message ?? "Unable to register your business.",
      );
      return;
    }

    setCreatedBusiness({
      id: json.data.business.id,
      name: json.data.business.name,
      slug: json.data.business.slug,
      referralAttribution: json.data.referralAttribution,
    });
    router.refresh();
  }

  if (!isEmailVerified) {
    return (
      <Card className="border-border bg-card">
        <CardHeader>
          <CardTitle className="text-xl font-semibold">
            Email verification required
          </CardTitle>
          <CardDescription>
            Please verify your email address before registering a business on
            Slotwise.
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button variant="outline" asChild>
            <Link href="/account">Go to Account Settings</Link>
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (createdBusiness) {
    return (
      <Card className="border-border bg-card">
        <CardHeader className="space-y-2">
          <div className="flex h-10 w-10 items-center justify-center rounded-md bg-accent text-primary">
            <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
          </div>
          <CardTitle className="text-xl font-semibold">
            Business submitted for review
          </CardTitle>
          <CardDescription>
            <span className="font-medium text-foreground">
              {createdBusiness.name}
            </span>{" "}
            (<span className="font-mono text-xs">/b/{createdBusiness.slug}</span>)
            has been registered with status{" "}
            <span className="font-medium text-foreground">
              pending_verification
            </span>
            . A platform administrator will review and activate your storefront.
          </CardDescription>
        </CardHeader>
        {createdBusiness.referralAttribution?.submitted && (
          <CardContent className="pt-0">
            <p
              className={`rounded-md border px-3 py-2 text-xs ${
                createdBusiness.referralAttribution.attributed
                  ? "border-primary/20 bg-accent/60 text-foreground"
                  : "border-amber-200 bg-amber-50 text-amber-900"
              }`}
            >
              {createdBusiness.referralAttribution.attributed
                ? "Referral attribution has been recorded for your business."
                : "Your business was created, though the entered referral code could not be attributed (inactive, unrecognized, or self-referral rejected)."}
            </p>
          </CardContent>
        )}
        <CardFooter className="flex flex-wrap gap-3">
          {selectedPlan && (
            <Button asChild>
              <Link
                href={`/dashboard/${createdBusiness.id}/billing?plan=${selectedPlan}${selectedPlan !== "starter" ? `&interval=${selectedInterval}` : ""}`}
              >
                Continue to {selectedPlan.replace("_", " ")} Plan
              </Link>
            </Button>
          )}
          <Button variant={selectedPlan ? "outline" : "default"} asChild>
            <Link href={`/dashboard/${createdBusiness.id}`}>
              Open Business Dashboard
            </Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href="/account">Go to Account</Link>
          </Button>
          <Button variant="ghost" asChild>
            <Link href="/">Back to Home</Link>
          </Button>
        </CardFooter>
      </Card>
    );
  }

  return (
    <Card className="border-border bg-card">
      <CardHeader>
        <CardTitle className="text-xl font-semibold">
          Register your business
        </CardTitle>
        <CardDescription>
          New businesses start in pending verification until approved by a
          platform administrator.
        </CardDescription>
      </CardHeader>

      <form onSubmit={handleSubmit(onSubmit)} noValidate>
        <CardContent className="space-y-5">
          {serverError && (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {serverError}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="biz-name">Business name</Label>
              <Input
                id="biz-name"
                type="text"
                placeholder="Cedar & Pine Clinic"
                {...register("name", {
                  onChange: (e) => {
                    if (!slugEditedManually) {
                      setValue("slug", toSlug(e.target.value), {
                        shouldValidate: false,
                      });
                    }
                  },
                })}
              />
              {errors.name && (
                <p className="text-xs text-destructive">
                  {errors.name.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="biz-slug">Public URL slug</Label>
              <div className="flex items-center">
                <span className="inline-flex h-9 items-center rounded-l-md border border-r-0 border-input bg-muted px-2.5 font-mono text-xs text-muted-foreground">
                  /b/
                </span>
                <Input
                  id="biz-slug"
                  type="text"
                  className="rounded-l-none font-mono text-sm"
                  placeholder="cedar-pine-clinic"
                  {...register("slug", {
                    onChange: () => setSlugEditedManually(true),
                  })}
                />
              </div>
              {errors.slug && (
                <p className="text-xs text-destructive">
                  {errors.slug.message}
                </p>
              )}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="biz-category">Category</Label>
              <select
                id="biz-category"
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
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
              <Label htmlFor="biz-timezone">Business timezone</Label>
              <select
                id="biz-timezone"
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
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
            <Label htmlFor="biz-description">Description (optional)</Label>
            <Textarea
              id="biz-description"
              rows={3}
              placeholder="Briefly describe your services and walk-in desk."
              {...register("description")}
            />
            {errors.description && (
              <p className="text-xs text-destructive">
                {errors.description.message}
              </p>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="biz-email">Public contact email</Label>
              <Input
                id="biz-email"
                type="email"
                placeholder="desk@business.example"
                {...register("email")}
              />
              {errors.email && (
                <p className="text-xs text-destructive">
                  {errors.email.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="biz-phone">Public phone (optional)</Label>
              <Input
                id="biz-phone"
                type="tel"
                placeholder="+1 617 555 0100"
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
              <Label htmlFor="biz-address">Street address (optional)</Label>
              <Input
                id="biz-address"
                type="text"
                placeholder="120 Main St"
                {...register("addressLine1")}
              />
              {errors.addressLine1 && (
                <p className="text-xs text-destructive">
                  {errors.addressLine1.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="biz-city">City</Label>
              <Input
                id="biz-city"
                type="text"
                placeholder="Boston"
                {...register("city")}
              />
              {errors.city && (
                <p className="text-xs text-destructive">
                  {errors.city.message}
                </p>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="biz-state">State</Label>
                <Input
                  id="biz-state"
                  type="text"
                  placeholder="MA"
                  {...register("state")}
                />
                {errors.state && (
                  <p className="text-xs text-destructive">
                    {errors.state.message}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="biz-postal">Postal</Label>
                <Input
                  id="biz-postal"
                  type="text"
                  placeholder="02110"
                  {...register("postalCode")}
                />
                {errors.postalCode && (
                  <p className="text-xs text-destructive">
                    {errors.postalCode.message}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="biz-country">Country</Label>
                <Input
                  id="biz-country"
                  type="text"
                  maxLength={2}
                  placeholder="US"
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

          <div className="grid gap-4 rounded-lg border border-border bg-muted/25 p-3.5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="biz-referral">
                Business Referral Code{" "}
                <span className="font-normal text-muted-foreground">(Optional)</span>
              </Label>
              <Input
                id="biz-referral"
                type="text"
                placeholder="e.g. SWAB12CD"
                maxLength={20}
                {...register("referralCode")}
              />
              {defaultReferralCode && (
                <p className="text-[11px] text-primary">
                  Pre-filled from your invite link. Verified on submit (self-referrals are rejected).
                </p>
              )}
              {errors.referralCode && (
                <p className="text-xs text-destructive">
                  {errors.referralCode.message}
                </p>
              )}
            </div>
            <div className="flex items-center text-xs text-muted-foreground">
              {selectedPlan
                ? selectedPlan === "starter"
                  ? "Every newly approved business starts on Starter (Free) with no card or payment required."
                  : `Every newly approved business starts on Starter (Free). Your ${selectedPlan.replace("_", " ")} preference (${selectedInterval}) is linked as a manual request in Billing—no payment is collected and final commercial pricing is to be confirmed.`
                : "Every newly approved business starts on Starter (Free) and includes one 14-day Professional evaluation trial per owner account with no payment required."}
            </div>
          </div>
        </CardContent>

        <CardFooter className="flex justify-between gap-3 border-t border-border pt-4">
          <Button type="button" variant="outline" asChild>
            <Link href="/account">Cancel</Link>
          </Button>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Submitting...
              </>
            ) : (
              "Submit for verification"
            )}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
