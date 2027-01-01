"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  Copy,
  Loader2,
  Lock,
  MailPlus,
  Trash2,
  UserCheck,
  UserMinus,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { formatSubscriptionDate } from "@/lib/subscriptions/ui-helpers";
import type { InviteStatus, MemberRole } from "@/types/database";

export interface TeamMemberItem {
  id: string;
  business_id: string;
  user_id: string;
  role: MemberRole;
  display_name: string;
  job_title: string | null;
  counter_label: string | null;
  is_active: boolean;
  is_accepting_queue: boolean;
  email: string | null;
}

export interface StaffInviteItem {
  id: string;
  email: string;
  role: MemberRole;
  status: InviteStatus;
  expires_at: string;
  created_at: string;
}

interface TeamManagerProps {
  businessId: string;
  businessTimezone?: string | null;
  primaryOwnerId: string;
  isOwner: boolean;
  initialMembers: TeamMemberItem[];
  initialInvites: StaffInviteItem[];
}

export function TeamManager({
  businessId,
  businessTimezone,
  primaryOwnerId,
  isOwner,
  initialMembers,
  initialInvites,
}: TeamManagerProps) {
  const router = useRouter();
  const { toast } = useToast();
  const [members, setMembers] = useState<TeamMemberItem[]>(initialMembers);
  const [invites, setInvites] = useState<StaffInviteItem[]>(initialInvites);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<MemberRole>("staff");
  const [inviting, setInviting] = useState(false);
  const [latestAcceptUrl, setLatestAcceptUrl] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [editingMember, setEditingMember] = useState<TeamMemberItem | null>(null);
  const [editDisplayName, setEditDisplayName] = useState("");
  const [editJobTitle, setEditJobTitle] = useState("");
  const [editCounterLabel, setEditCounterLabel] = useState("");
  const [editAcceptingQueue, setEditAcceptingQueue] = useState(true);
  const [savingMemberId, setSavingMemberId] = useState<string | null>(null);
  const [removingMemberId, setRemovingMemberId] = useState<string | null>(null);
  const [revokingInviteId, setRevokingInviteId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(0);

  useEffect(() => {
    const id = setTimeout(() => setNowMs(Date.now()), 0);
    return () => clearTimeout(id);
  }, [invites]);

  async function refreshTeam() {
    const res = await fetch(`/api/v1/businesses/${businessId}/team`, {
      cache: "no-store",
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.data) {
      setMembers(json.data.members ?? []);
      setInvites(json.data.invites ?? []);
    }
  }

  async function handleSendInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!isOwner) return;
    setErrorMsg(null);
    setLatestAcceptUrl(null);
    setInviting(true);

    try {
      const res = await fetch(`/api/v1/businesses/${businessId}/invites`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: inviteEmail.trim(),
          role: inviteRole,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = json?.error?.message ?? "Unable to send invitation.";
        setErrorMsg(msg);
        toast({ title: "Invite failed", description: msg, variant: "error" });
        return;
      }

      setInviteEmail("");
      setLatestAcceptUrl(json?.data?.acceptUrl ?? null);
      toast({
        title: "Invitation created",
        description: "Invitation link prepared and notification queued.",
        variant: "success",
      });
      await refreshTeam();
      router.refresh();
    } catch {
      const msg = "Network error while sending invitation.";
      setErrorMsg(msg);
      toast({ title: "Invite failed", description: msg, variant: "error" });
    } finally {
      setInviting(false);
    }
  }

  async function handleCopyInviteUrl() {
    if (!latestAcceptUrl) return;
    try {
      await navigator.clipboard.writeText(latestAcceptUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      toast({
        title: "Copy failed",
        description: "Unable to access clipboard. Copy the link manually.",
        variant: "error",
      });
    }
  }

  async function handleRevokeInvite(inviteId: string) {
    if (!isOwner) return;
    setErrorMsg(null);
    setRevokingInviteId(inviteId);
    try {
      const res = await fetch(
        `/api/v1/businesses/${businessId}/invites/${inviteId}`,
        { method: "DELETE" },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = json?.error?.message ?? "Unable to revoke invitation.";
        setErrorMsg(msg);
        toast({ title: "Revoke failed", description: msg, variant: "error" });
        return;
      }
      toast({ title: "Invitation revoked", variant: "success" });
      await refreshTeam();
      router.refresh();
    } catch {
      const msg = "Network error while revoking invitation.";
      setErrorMsg(msg);
      toast({ title: "Revoke failed", description: msg, variant: "error" });
    } finally {
      setRevokingInviteId(null);
    }
  }

  function openEditDialog(member: TeamMemberItem) {
    setEditingMember(member);
    setEditDisplayName(member.display_name);
    setEditJobTitle(member.job_title ?? "");
    setEditCounterLabel(member.counter_label ?? "");
    setEditAcceptingQueue(member.is_accepting_queue);
  }

  async function handleSaveMemberDetails() {
    if (!editingMember || !isOwner) return;
    setErrorMsg(null);
    setSavingMemberId(editingMember.id);
    try {
      const res = await fetch(
        `/api/v1/businesses/${businessId}/team/${editingMember.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            displayName: editDisplayName.trim(),
            jobTitle: editJobTitle.trim() || null,
            counterLabel: editCounterLabel.trim() || null,
            isAcceptingQueue: editAcceptingQueue,
          }),
        },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = json?.error?.message ?? "Unable to save team member.";
        setErrorMsg(msg);
        toast({ title: "Save failed", description: msg, variant: "error" });
        return;
      }
      toast({ title: "Member profile updated", variant: "success" });
      setEditingMember(null);
      await refreshTeam();
      router.refresh();
    } catch {
      const msg = "Network error while saving team member.";
      setErrorMsg(msg);
      toast({ title: "Save failed", description: msg, variant: "error" });
    } finally {
      setSavingMemberId(null);
    }
  }

  async function handleRemoveMember(member: TeamMemberItem) {
    if (!isOwner || member.user_id === primaryOwnerId) return;
    setErrorMsg(null);
    setRemovingMemberId(member.id);
    try {
      const res = await fetch(
        `/api/v1/businesses/${businessId}/team/${member.id}`,
        { method: "DELETE" },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = json?.error?.message ?? "Unable to remove team member.";
        setErrorMsg(msg);
        toast({ title: "Removal blocked", description: msg, variant: "error" });
        return;
      }
      toast({
        title: "Team member removed",
        description: `${member.display_name} was removed from this workspace.`,
        variant: "success",
      });
      await refreshTeam();
      router.refresh();
    } catch {
      const msg = "Network error while removing team member.";
      setErrorMsg(msg);
      toast({ title: "Removal failed", description: msg, variant: "error" });
    } finally {
      setRemovingMemberId(null);
    }
  }

  async function handleToggleActive(member: TeamMemberItem) {
    if (!isOwner) return;
    setErrorMsg(null);
    setSavingMemberId(member.id);
    try {
      const res = await fetch(
        `/api/v1/businesses/${businessId}/team/${member.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ isActive: !member.is_active }),
        },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = json?.error?.message ?? "Unable to update member status.";
        setErrorMsg(msg);
        toast({ title: "Update failed", description: msg, variant: "error" });
        return;
      }
      toast({
        title: member.is_active ? "Member deactivated" : "Member reactivated",
        variant: "success",
      });
      await refreshTeam();
      router.refresh();
    } catch {
      const msg = "Network error while updating member status.";
      setErrorMsg(msg);
      toast({ title: "Update failed", description: msg, variant: "error" });
    } finally {
      setSavingMemberId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-primary">
          Workspace Access
        </p>
        <h2 className="mt-0.5 text-2xl font-semibold tracking-tight text-foreground">
          Team &amp; Staff Invitations
        </h2>
        <p className="text-sm text-muted-foreground">
          Invite team members, manage public provider display profiles, and control workspace access.
        </p>
      </div>

      {!isOwner && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground"
        >
          <Lock className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            You have staff read-only visibility here. Business owners manage team invitations and member status.
          </span>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {errorMsg}
        </div>
      )}

      {isOwner && (
        <Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg font-semibold">
              <MailPlus className="h-4 w-4 text-primary" />
              Invite Team Member
            </CardTitle>
            <CardDescription>
              Invitations generate a single-use encrypted token bound strictly to the recipient&apos;s verified email address.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form
              onSubmit={handleSendInvite}
              className="grid gap-3 sm:grid-cols-12 sm:items-end"
            >
              <div className="space-y-1.5 sm:col-span-6">
                <Label htmlFor="invite-email">Teammate Email</Label>
                <Input
                  id="invite-email"
                  type="email"
                  required
                  placeholder="staff@clinic.example"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                />
              </div>
              <div className="space-y-1.5 sm:col-span-3">
                <Label htmlFor="invite-role">Role</Label>
                <select
                  id="invite-role"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as MemberRole)}
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="staff">Staff</option>
                  <option value="owner">Owner</option>
                </select>
              </div>
              <div className="sm:col-span-3">
                <Button type="submit" className="w-full" disabled={inviting}>
                  {inviting ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Sending...
                    </>
                  ) : (
                    "Send Invitation"
                  )}
                </Button>
              </div>
            </form>

            {latestAcceptUrl && (
              <div className="flex flex-col justify-between gap-2 rounded-lg border border-primary/25 bg-accent/50 px-3.5 py-2.5 text-xs sm:flex-row sm:items-center">
                <div className="min-w-0">
                  <p className="font-semibold text-foreground">
                    Direct acceptance link (shown once):
                  </p>
                  <p className="truncate font-mono text-muted-foreground">
                    {latestAcceptUrl}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleCopyInviteUrl}
                  className="shrink-0"
                >
                  {copiedUrl ? (
                    <>
                      <Check className="mr-1.5 h-3.5 w-3.5" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="mr-1.5 h-3.5 w-3.5" />
                      Copy Link
                    </>
                  )}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card className="border-border bg-card">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg font-semibold">
            <Users className="h-4 w-4 text-primary" />
            Team Roster ({members.length})
          </CardTitle>
          <CardDescription>
            Active members appear as booking providers and can access operational dashboard tools.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {members.length === 0 ? (
            <EmptyState
              icon={Users}
              title="No team members found"
              description="Workspace owners and invited staff members appear here."
            />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Member</TableHead>
                    <TableHead>Title</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Status</TableHead>
                    {isOwner && <TableHead className="text-right">Actions</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {members.map((m) => {
                    const isPrimaryOwner = m.user_id === primaryOwnerId;
                    return (
                      <TableRow key={m.id}>
                        <TableCell>
                          <div className="font-medium text-foreground">
                            {m.display_name}
                          </div>
                          {m.email && (
                            <div className="text-xs text-muted-foreground">
                              {m.email}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {m.job_title ?? "—"}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="capitalize">
                            {m.role}
                            {isPrimaryOwner ? " · Primary" : ""}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant="outline"
                            className={
                              m.is_active
                                ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                                : "bg-muted text-muted-foreground"
                            }
                          >
                            {m.is_active ? "Active" : "Inactive"}
                          </Badge>
                        </TableCell>
                        {isOwner && (
                          <TableCell className="text-right">
                            <div className="inline-flex gap-1.5">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => openEditDialog(m)}
                              >
                                Edit Profile
                              </Button>
                              {!isPrimaryOwner && (
                                <>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={
                                      savingMemberId === m.id ||
                                      removingMemberId === m.id
                                    }
                                    onClick={() => handleToggleActive(m)}
                                  >
                                    {m.is_active ? (
                                      <>
                                        <UserMinus className="mr-1 h-3.5 w-3.5" />
                                        Deactivate
                                      </>
                                    ) : (
                                      <>
                                        <UserCheck className="mr-1 h-3.5 w-3.5" />
                                        Activate
                                      </>
                                    )}
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={
                                      savingMemberId === m.id ||
                                      removingMemberId === m.id
                                    }
                                    onClick={() => handleRemoveMember(m)}
                                    title="Remove member"
                                  >
                                    <Trash2 className="mr-1 h-3.5 w-3.5 text-destructive" />
                                    Remove
                                  </Button>
                                </>
                              )}
                            </div>
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {isOwner && (
        <Card className="border-border bg-card">
          <CardHeader>
            <CardTitle className="text-lg font-semibold">
              Invitation History ({invites.length})
            </CardTitle>
            <CardDescription>
              Pending and resolved invitations issued for this workspace.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {invites.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No staff invitations have been sent yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Email</TableHead>
                      <TableHead>Role</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Expires</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {invites.map((inv) => {
                      const isExpired =
                        nowMs > 0 &&
                        inv.status === "pending" &&
                        new Date(inv.expires_at).getTime() <= nowMs;
                      const displayStatus = isExpired ? "expired" : inv.status;
                      return (
                        <TableRow key={inv.id}>
                          <TableCell className="text-sm">{inv.email}</TableCell>
                          <TableCell className="text-xs capitalize">
                            {inv.role}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="capitalize">
                              {displayStatus}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground tabular-nums">
                            {formatSubscriptionDate(
                              inv.expires_at,
                              businessTimezone,
                            )}
                          </TableCell>
                          <TableCell className="text-right">
                            {inv.status === "pending" && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={revokingInviteId === inv.id}
                                onClick={() => handleRevokeInvite(inv.id)}
                              >
                                <Trash2 className="mr-1 h-3.5 w-3.5" />
                                Revoke
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Dialog
        open={Boolean(editingMember)}
        onOpenChange={(open) => {
          if (!open) setEditingMember(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Member Profile</DialogTitle>
            <DialogDescription>
              Update storefront provider details for {editingMember?.display_name}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="member-display-name">Display name</Label>
              <Input
                id="member-display-name"
                value={editDisplayName}
                onChange={(e) => setEditDisplayName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="member-job-title">Job title (optional)</Label>
              <Input
                id="member-job-title"
                placeholder="Lead Stylist"
                value={editJobTitle}
                onChange={(e) => setEditJobTitle(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="member-counter">Counter / Room label (optional)</Label>
              <Input
                id="member-counter"
                placeholder="Desk 2"
                value={editCounterLabel}
                onChange={(e) => setEditCounterLabel(e.target.value)}
              />
            </div>
            <label className="flex items-center gap-2 pt-1 text-sm text-foreground">
              <input
                type="checkbox"
                checked={editAcceptingQueue}
                onChange={(e) => setEditAcceptingQueue(e.target.checked)}
                className="h-4 w-4 rounded border-input accent-primary"
              />
              Accepting walk-in queue assignments
            </label>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setEditingMember(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={savingMemberId !== null}
              onClick={handleSaveMemberDetails}
            >
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
