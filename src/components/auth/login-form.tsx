"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { Eye, EyeOff, Loader2 } from "lucide-react";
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
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { loginSchema, type LoginInput } from "@/schemas/auth";

interface LoginFormProps {
  nextPath?: string;
  initialError?: string;
}

export function LoginForm({ nextPath, initialError }: LoginFormProps) {
  const router = useRouter();
  const safeNext = nextPath ? sanitizeNextPath(nextPath, "/account") : null;
  const [serverError, setServerError] = useState<string | null>(
    initialError === "verification_failed"
      ? "Email verification link is invalid or expired. Please sign in or request a new link."
      : null,
  );
  const [needsVerificationEmail, setNeedsVerificationEmail] = useState<
    string | null
  >(null);
  const [resendMessage, setResendMessage] = useState<string | null>(null);
  const [isResending, setIsResending] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
  });

  async function onSubmit(values: LoginInput) {
    setServerError(null);
    setResendMessage(null);
    setNeedsVerificationEmail(null);

    const supabase = createSupabaseBrowserClient();
    const { data, error } = await supabase.auth.signInWithPassword({
      email: values.email,
      password: values.password,
    });

    if (error) {
      if (error.message.toLowerCase().includes("email not confirmed")) {
        setNeedsVerificationEmail(values.email);
        setServerError(
          "Please verify your email address before signing in.",
        );
      } else {
        setServerError("Invalid email or password.");
      }
      return;
    }

    const fallback =
      data.user?.app_metadata?.platform_role === "admin" ? "/admin" : "/account";
    const destination = sanitizeNextPath(nextPath, fallback);
    router.push(destination);
    router.refresh();
  }

  async function handleResendVerification() {
    if (!needsVerificationEmail) return;
    setIsResending(true);
    setResendMessage(null);

    try {
      const response = await fetch("/api/v1/auth/resend-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: needsVerificationEmail,
          ...(safeNext ? { next: safeNext } : {}),
        }),
      });
      const json = await response.json().catch(() => null);
      setIsResending(false);
      if (!response.ok) {
        setServerError(
          json?.error?.message ??
            "Unable to resend verification email right now.",
        );
        return;
      }
      setResendMessage(
        json?.data?.suppressed
          ? "Verification email delivery is suppressed in this isolated environment. No external email was sent."
          : "A new verification link has been sent to your email.",
      );
    } catch {
      setIsResending(false);
      setServerError("Unable to resend verification email right now.");
    }
  }

  return (
    <Card className="w-full max-w-md border-border bg-card">
      <CardHeader className="space-y-1">
        <CardTitle className="text-2xl font-semibold">Sign in</CardTitle>
        <CardDescription>
          Access your Slotwise bookings, profile, or business workspace.
        </CardDescription>
      </CardHeader>

      <form onSubmit={handleSubmit(onSubmit)} noValidate>
        <CardContent className="space-y-4">
          {serverError && (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              <p>{serverError}</p>
              {needsVerificationEmail && (
                <button
                  type="button"
                  onClick={handleResendVerification}
                  disabled={isResending}
                  className="mt-1.5 font-medium underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
                >
                  {isResending
                    ? "Sending verification link..."
                    : "Resend verification email"}
                </button>
              )}
            </div>
          )}

          {resendMessage && (
            <p
              role="status"
              className="rounded-md border border-primary/25 bg-accent px-3 py-2 text-sm text-foreground"
            >
              {resendMessage}
            </p>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="login-email">Email</Label>
            <Input
              id="login-email"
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
            <div className="flex items-center justify-between">
              <Label htmlFor="login-password">Password</Label>
              <Link
                href="/auth/reset"
                className="text-xs font-medium text-primary hover:underline"
              >
                Forgot password?
              </Link>
            </div>
            <div className="relative">
              <Input
                id="login-password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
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
        </CardContent>

        <CardFooter className="flex flex-col gap-3 pt-2">
          <Button type="submit" className="w-full" disabled={isSubmitting}>
            {isSubmitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Signing in...
              </>
            ) : (
              "Sign in"
            )}
          </Button>
          <p className="text-center text-sm text-muted-foreground">
            Don&apos;t have an account?{" "}
            <Link
              href={
                safeNext
                  ? `/auth/signup?next=${encodeURIComponent(safeNext)}`
                  : "/auth/signup"
              }
              className="font-medium text-primary hover:underline"
            >
              Create an account
            </Link>
          </p>
        </CardFooter>
      </form>
    </Card>
  );
}
