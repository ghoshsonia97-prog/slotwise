"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, ShieldAlert, UserPlus } from "lucide-react";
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

interface AcceptInviteCardProps {
  token: string;
  isSignedIn: boolean;
  userEmail: string | null;
  isEmailVerified: boolean;
  defaultDisplayName: string;
}

export function AcceptInviteCard({
  token,
  isSignedIn,
  userEmail,
  isEmailVerified,
  defaultDisplayName,
}: AcceptInviteCardProps) {
  const router = useRouter();
  const { toast } = useToast();
  const [displayName, setDisplayName] = useState(defaultDisplayName);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [acceptedBusiness, setAcceptedBusiness] = useState<{
    id: string;
    name: string;
    role: string;
  } | null>(null);

  const nextUrl = `/invites/accept?token=${encodeURIComponent(token)}`;

  async function handleAccept() {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/invites/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          ...(displayName.trim().length >= 2
            ? { displayName: displayName.trim() }
            : {}),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = json?.error?.message ?? "Unable to accept invitation.";
        setErrorMsg(msg);
        toast({ title: "Could not accept invite", description: msg, variant: "error" });
        return;
      }

      const data = json.data as {
        businessId: string;
        businessName: string;
        role: string;
      };
      setAcceptedBusiness({
        id: data.businessId,
        name: data.businessName,
        role: data.role,
      });
      toast({
        title: `Joined ${data.businessName}`,
        description: `Your ${data.role} membership is active.`,
        variant: "success",
      });
      router.refresh();
    } catch {
      const msg = "Network error while accepting invitation. Please try again.";
      setErrorMsg(msg);
      toast({ title: "Could not accept invite", description: msg, variant: "error" });
    } finally {
      setSubmitting(false);
    }
  }

  if (!token) {
    return (
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader>
          <CardTitle>Invalid Invitation Link</CardTitle>
          <CardDescription>
            This invitation URL is missing its verification token. Ask the business owner to resend the invitation link.
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button variant="outline" className="w-full" asChild>
            <Link href="/">Return Home</Link>
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (acceptedBusiness) {
    return (
      <Card className="w-full max-w-md border-emerald-200 bg-card dark:border-emerald-900">
        <CardHeader className="space-y-2">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
            <CheckCircle2 className="h-5 w-5" />
          </div>
          <CardTitle>Welcome to {acceptedBusiness.name}</CardTitle>
          <CardDescription>
            Your <span className="font-medium capitalize">{acceptedBusiness.role}</span> workspace access is now active.
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button className="w-full" asChild>
            <Link href={`/dashboard/${acceptedBusiness.id}`}>
              Open Business Dashboard
            </Link>
          </Button>
        </CardFooter>
      </Card>
    );
  }

  return (
    <Card className="w-full max-w-md border-border bg-card">
      <CardHeader className="space-y-2">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent text-primary">
          <UserPlus className="h-5 w-5" />
        </div>
        <CardTitle>Accept Team Invitation</CardTitle>
        <CardDescription>
          Join a Slotwise business workspace to manage schedules and appointments.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {errorMsg && (
          <div
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {errorMsg}
          </div>
        )}

        {!isSignedIn ? (
          <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-3.5 text-sm">
            <p className="text-foreground">
              Sign in with the invited email address to accept this invitation.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" asChild>
                <Link href={`/auth/login?next=${encodeURIComponent(nextUrl)}`}>
                  Sign in
                </Link>
              </Button>
              <Button size="sm" variant="outline" asChild>
                <Link href={`/auth/signup?next=${encodeURIComponent(nextUrl)}`}>
                  Create account
                </Link>
              </Button>
            </div>
          </div>
        ) : !isEmailVerified ? (
          <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Verify your email ({userEmail}) first via{" "}
              <Link href="/account" className="font-semibold underline">
                Account settings
              </Link>{" "}
              before accepting a staff invitation.
            </span>
          </div>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              Signed in as <span className="font-medium text-foreground">{userEmail}</span>
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="accept-display-name">Display name for bookings</Label>
              <Input
                id="accept-display-name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Your name"
              />
            </div>
          </>
        )}
      </CardContent>

      {isSignedIn && isEmailVerified && (
        <CardFooter>
          <Button
            type="button"
            className="w-full"
            disabled={submitting}
            onClick={handleAccept}
          >
            {submitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Joining workspace...
              </>
            ) : (
              "Accept Invitation"
            )}
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}
