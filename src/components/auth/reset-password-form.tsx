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
import { useToast } from "@/components/ui/toast";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  resetPasswordRequestSchema,
  updatePasswordSchema,
  type ResetPasswordRequestInput,
  type UpdatePasswordInput,
} from "@/schemas/auth";

interface ResetPasswordFormProps {
  mode: "request" | "update";
}

export function ResetPasswordForm({ mode }: ResetPasswordFormProps) {
  const router = useRouter();
  const { toast } = useToast();
  const [serverError, setServerError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);

  const requestForm = useForm<ResetPasswordRequestInput>({
    resolver: zodResolver(resetPasswordRequestSchema),
    defaultValues: { email: "" },
  });

  const updateForm = useForm<UpdatePasswordInput>({
    resolver: zodResolver(updatePasswordSchema),
    defaultValues: { password: "", confirmPassword: "" },
  });

  async function onRequestReset(values: ResetPasswordRequestInput) {
    setServerError(null);
    setSuccessMessage(null);

    let suppressed = false;
    try {
      const apiRes = await fetch("/api/v1/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const apiJson = await apiRes.json().catch(() => null);
      if (!apiRes.ok) {
        setServerError(
          apiJson?.error?.message ?? "Unable to send reset link. Please try again.",
        );
        return;
      }
      suppressed = Boolean(apiJson?.data?.suppressed);
    } catch {
      setServerError("Unable to send reset link. Please try again.");
      return;
    }

    const msg = suppressed
      ? "Email delivery is suppressed in this isolated environment. If an account exists for that email, no reset email was sent."
      : "If an account exists for that email, a password reset link has been sent.";
    setSuccessMessage(msg);
    toast({
      title: suppressed ? "Reset email suppressed" : "Reset link requested",
      description: msg,
      variant: "success",
    });
  }

  async function onUpdatePassword(values: UpdatePasswordInput) {
    setServerError(null);
    setSuccessMessage(null);
    const supabase = createSupabaseBrowserClient();

    const { error } = await supabase.auth.updateUser({
      password: values.password,
    });

    if (error) {
      setServerError(
        "Your reset session is invalid or expired. Please request a new reset link.",
      );
      return;
    }

    toast({
      title: "Password updated",
      description: "Your Slotwise password has been saved.",
      variant: "success",
    });
    router.push("/account");
    router.refresh();
  }

  if (mode === "update") {
    return (
      <Card className="w-full max-w-md border-border bg-card shadow-sm">
        <CardHeader className="space-y-1">
          <CardTitle className="text-2xl font-semibold">
            Set a new password
          </CardTitle>
          <CardDescription>
            Choose a strong password for your Slotwise account.
          </CardDescription>
        </CardHeader>

        <form onSubmit={updateForm.handleSubmit(onUpdatePassword)} noValidate>
          <CardContent className="space-y-4">
            {serverError && (
              <div
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                {serverError}
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="reset-new-password">New password</Label>
              <div className="relative">
                <Input
                  id="reset-new-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  className="pr-10"
                  {...updateForm.register("password")}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-muted-foreground hover:text-foreground"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
              {updateForm.formState.errors.password && (
                <p className="text-xs text-destructive">
                  {updateForm.formState.errors.password.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="reset-confirm-password">
                Confirm new password
              </Label>
              <Input
                id="reset-confirm-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                {...updateForm.register("confirmPassword")}
              />
              {updateForm.formState.errors.confirmPassword && (
                <p className="text-xs text-destructive">
                  {updateForm.formState.errors.confirmPassword.message}
                </p>
              )}
            </div>
          </CardContent>

          <CardFooter className="flex flex-col gap-3 pt-2">
            <Button
              type="submit"
              className="w-full"
              disabled={updateForm.formState.isSubmitting}
            >
              {updateForm.formState.isSubmitting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Updating password...
                </>
              ) : (
                "Update password"
              )}
            </Button>
            <div className="flex items-center justify-between gap-2 text-center text-xs text-muted-foreground">
              <Link
                href="/auth/reset"
                className="font-medium text-primary hover:underline"
              >
                Request a new reset link
              </Link>
              <Link
                href="/auth/login"
                className="font-medium text-primary hover:underline"
              >
                Back to sign in
              </Link>
            </div>
          </CardFooter>
        </form>
      </Card>
    );
  }

  return (
    <Card className="w-full max-w-md border-border bg-card shadow-sm">
      <CardHeader className="space-y-1">
        <CardTitle className="text-2xl font-semibold">Reset password</CardTitle>
        <CardDescription>
          Enter your email address and we&apos;ll send you a reset link.
        </CardDescription>
      </CardHeader>

      <form onSubmit={requestForm.handleSubmit(onRequestReset)} noValidate>
        <CardContent className="space-y-4">
          {serverError && (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {serverError}
            </div>
          )}
          {successMessage && (
            <p
              role="status"
              className="rounded-md border border-primary/25 bg-accent px-3 py-2 text-sm text-foreground"
            >
              {successMessage}
            </p>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="reset-email">Email</Label>
            <Input
              id="reset-email"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              {...requestForm.register("email")}
            />
            {requestForm.formState.errors.email && (
              <p className="text-xs text-destructive">
                {requestForm.formState.errors.email.message}
              </p>
            )}
          </div>
        </CardContent>

        <CardFooter className="flex flex-col gap-3 pt-2">
          <Button
            type="submit"
            className="w-full"
            disabled={requestForm.formState.isSubmitting}
          >
            {requestForm.formState.isSubmitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Sending link...
              </>
            ) : (
              "Send reset link"
            )}
          </Button>
          <Link
            href="/auth/login"
            className="text-sm font-medium text-primary hover:underline"
          >
            Back to sign in
          </Link>
        </CardFooter>
      </form>
    </Card>
  );
}
