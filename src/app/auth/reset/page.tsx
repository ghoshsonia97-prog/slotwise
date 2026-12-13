import type { Metadata } from "next";
import { Suspense } from "react";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";

export const metadata: Metadata = {
  title: "Reset password",
};

async function ResetContent({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string }>;
}) {
  const params = await searchParams;
  const mode = params.mode === "update" ? "update" : "request";
  return <ResetPasswordForm mode={mode} />;
}

export default function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="h-64 w-full max-w-md animate-pulse rounded-lg border border-border bg-card" />
      }
    >
      <ResetContent searchParams={searchParams} />
    </Suspense>
  );
}
