"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { CheckCircle2, Eye, EyeOff, Loader2 } from "lucide-react";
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
import { sanitizeNextPath } from "@/lib/auth/redirect";
import { signupSchema, type SignupInput } from "@/schemas/auth";

export function SignupForm({
  nextPath,
  selectedPlan,
  referralCode,
}: {
  nextPath?: string;
  selectedPlan?: string | null;
  referralCode?: string | null;
}) {
  const router = useRouter();
  const safeNext = sanitizeNextPath(nextPath, "/account");
  const [serverError, setServerError] = useState<string | null>(null);
  const [verificationSentTo, setVerificationSentTo] = useState<string | null>(
    null,
  );
  const [verificationSuppressed, setVerificationSuppressed] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<SignupInput>({
    resolver: zodResolver(signupSchema),
    defaultValues: {
      fullName: "",
      email: "",
      password: "",
      confirmPassword: "",
    },
  });

  async function onSubmit(values: SignupInput) {
    setServerError(null);
    setVerificationSuppressed(false);

    try {
      const apiRes = await fetch("/api/v1/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...values, next: safeNext }),
      });
      const apiJson = await apiRes.json().catch(() => null);

      if (!apiRes.ok) {
        setServerError(
          apiJson?.error?.message ?? "Unable to create your account right now.",
        );
        return;
      }

      if (apiJson?.data?.sessionEstablished) {
        router.push(safeNext);
        router.refresh();
        return;
      }

      setVerificationSuppressed(Boolean(apiJson?.data?.suppressed));
      setVerificationSentTo(values.email);
    } catch {
      setServerError("Unable to create your account right now.");
    }
  }

  if (verificationSentTo) {
    return (
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="space-y-2">
          <div className="flex h-10 w-10 items-center justify-center rounded-md bg-accent text-primary">
            <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
          </div>
          <CardTitle className="text-xl font-semibold">
            {verificationSuppressed
              ? "Email delivery disabled in staging"
              : "Verify your email"}
          </CardTitle>
          <CardDescription>
            {verificationSuppressed ? (
              <>
                Email delivery is suppressed in this isolated environment. No
                confirmation email or account creation request was sent for{" "}
                <span className="font-medium text-foreground">
                  {verificationSentTo}
                </span>
                .
              </>
            ) : (
              <>
                We sent a confirmation link to{" "}
                <span className="font-medium text-foreground">
                  {verificationSentTo}
                </span>
                . Open the link in your inbox to activate your account and
                continue.
              </>
            )}
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button variant="outline" className="w-full" asChild>
            <Link
              href={
                safeNext !== "/account"
                  ? `/auth/login?next=${encodeURIComponent(safeNext)}`
                  : "/auth/login"
              }
            >
              Return to Sign in
            </Link>
          </Button>
        </CardFooter>
      </Card>
    );
  }

  return (
    <Card className="w-full max-w-md border-border bg-card">
      <CardHeader className="space-y-1">
        <CardTitle className="text-2xl font-semibold">
          Create an account
        </CardTitle>
        <CardDescription>
          Book appointments, track queues, or register your business on Slotwise.
        </CardDescription>
      </CardHeader>

      <form onSubmit={handleSubmit(onSubmit)} noValidate>
        <CardContent className="space-y-4">
          {(selectedPlan || referralCode) && (
            <div className="rounded-md border border-primary/20 bg-accent/60 px-3 py-2 text-xs text-foreground">
              {selectedPlan && (
                <p>
                  {selectedPlan === "starter" ? (
                    <>
                      Selected workspace tier:{" "}
                      <span className="font-semibold">Starter (Free)</span>{" "}
                      — carried into business onboarding after verification.
                    </>
                  ) : (
                    <>
                      Requested plan preference:{" "}
                      <span className="font-semibold capitalize">
                        {selectedPlan.replace("_", " ")}
                      </span>{" "}
                      — carried into onboarding as a manual request (no payment
                      collected; commercial pricing is to be confirmed).
                    </>
                  )}
                </p>
              )}
              {referralCode && (
                <p className={selectedPlan ? "mt-1" : undefined}>
                  Referral code{" "}
                  <span className="font-mono font-semibold">{referralCode}</span>{" "}
                  will be pre-filled when you register your business.
                </p>
              )}
            </div>
          )}
          {serverError && (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {serverError}
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="signup-name">Full name</Label>
            <Input
              id="signup-name"
              type="text"
              autoComplete="name"
              placeholder="Jordan Patel"
              aria-invalid={Boolean(errors.fullName)}
              {...register("fullName")}
            />
            {errors.fullName && (
              <p className="text-xs text-destructive">
                {errors.fullName.message}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="signup-email">Email</Label>
            <Input
              id="signup-email"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              aria-invalid={Boolean(errors.email)}
              {...register("email")}
            />
            {errors.email && (
              <p className="text-xs text-destructive">{errors.email.message}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="signup-password">Password</Label>
            <div className="relative">
              <Input
                id="signup-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                placeholder="Minimum 8 characters"
                aria-invalid={Boolean(errors.password)}
                className="pr-10"
                {...register("password")}
              />
              <button
                type="button"
                aria-pressed={showPassword}
                aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
            {errors.password && (
              <p className="text-xs text-destructive">
                {errors.password.message}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="signup-confirm">Confirm password</Label>
            <Input
              id="signup-confirm"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              aria-invalid={Boolean(errors.confirmPassword)}
              {...register("confirmPassword")}
            />
            {errors.confirmPassword && (
              <p className="text-xs text-destructive">
                {errors.confirmPassword.message}
              </p>
            )}
          </div>
        </CardContent>

        <CardFooter className="flex flex-col gap-3 pt-2">
          <Button type="submit" className="w-full" disabled={isSubmitting}>
            {isSubmitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Creating account...
              </>
            ) : (
              "Create account"
            )}
          </Button>
          <p className="text-center text-xs leading-relaxed text-muted-foreground">
            Review our{" "}
            <Link
              href="/privacy"
              className="font-medium text-foreground underline underline-offset-4 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xs"
            >
              Privacy Policy (Draft)
            </Link>{" "}
            and{" "}
            <Link
              href="/terms"
              className="font-medium text-foreground underline underline-offset-4 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xs"
            >
              Terms &amp; Conditions (Draft)
            </Link>
            .
          </p>
          <p className="text-center text-sm text-muted-foreground">
            Already have an account?{" "}
            <Link
              href={
                safeNext !== "/account"
                  ? `/auth/login?next=${encodeURIComponent(safeNext)}`
                  : "/auth/login"
              }
              className="font-medium text-primary hover:underline"
            >
              Sign in
            </Link>
          </p>
        </CardFooter>
      </form>
    </Card>
  );
}
