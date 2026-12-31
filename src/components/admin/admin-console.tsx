"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Building2, Loader2, Search, ShieldCheck } from "lucide-react";
import { AdminPaymentsTab } from "@/components/admin/admin-payments-tab";
import { AdminSaasTab } from "@/components/admin/admin-saas-tab";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { BUSINESS_STATUS_BADGE } from "@/lib/constants/business";
import { fetchJsonSafe } from "@/lib/http/client-fetch";
import type { BusinessStatus, Tables } from "@/types/database";

interface AdminOverview {
  businesses: {
    pending: number;
    active: number;
    suspended: number;
    archived: number;
    total: number;
  };
  activeCategories: number;
}

interface AdminBusinessRow {
  id: string;
  name: string;
  slug: string;
  status: BusinessStatus;
  is_published: boolean;
  city: string | null;
  country: string | null;
  timezone: string;
  created_at: string;
  approved_at: string | null;
  owner: { id: string; full_name: string; email: string } | null;
  category: { id: string; name: string; slug: string } | null;
}

interface AdminAuditLogRow {
  id: number;
  business_id: string | null;
  actor_id: string | null;
  action: string;
  target_type: string;
  target_id: string;
  metadata: Record<string, unknown>;
  created_at: string;
  actor: { full_name: string; email: string } | null;
}

const STATUS_BADGE: Record<BusinessStatus, string> = {
  pending_verification: "bg-amber-100 text-amber-900 border-amber-200",
  active: "bg-accent text-primary border-primary/20",
  suspended: "bg-destructive/15 text-destructive border-destructive/30",
  archived: "bg-muted text-muted-foreground border-border",
};

export function AdminConsole() {
  const { toast } = useToast();
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [businesses, setBusinesses] = useState<AdminBusinessRow[]>([]);
  const [categories, setCategories] = useState<Tables<"categories">[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogRow[]>([]);
  const [statusFilter, setStatusFilter] = useState<
    "pending_verification" | "all" | "active" | "suspended" | "archived"
  >("pending_verification");
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Business status modal state
  const [targetAction, setTargetAction] = useState<{
    business: AdminBusinessRow;
    nextStatus: "active" | "suspended" | "archived";
  } | null>(null);
  const [actionReason, setActionReason] = useState("");
  const [isMutating, setIsMutating] = useState(false);

  // Category creation state
  const [newCatName, setNewCatName] = useState("");
  const [newCatSlug, setNewCatSlug] = useState("");
  const [catSaving, setCatSaving] = useState(false);
  const [togglingCategoryId, setTogglingCategoryId] = useState<string | null>(
    null,
  );

  const isMountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const mutationAbortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  const loadData = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++requestSeqRef.current;

    setLoading(true);
    setErrorMsg(null);

    const bizParams = new URLSearchParams({
      status: statusFilter,
      limit: "50",
    });
    if (searchQuery.trim()) {
      bizParams.set("q", searchQuery.trim());
    }

    const fallbackError = "Unable to load platform administration data.";
    const [overviewRes, bizRes, catRes, logsRes] = await Promise.all([
      fetchJsonSafe<AdminOverview>("/api/v1/admin/overview", {
        signal: controller.signal,
        fallbackError,
      }),
      fetchJsonSafe<{ businesses?: AdminBusinessRow[] }>(
        `/api/v1/admin/businesses?${bizParams.toString()}`,
        {
          signal: controller.signal,
          fallbackError,
        },
      ),
      fetchJsonSafe<{ categories?: Tables<"categories">[] }>(
        "/api/v1/admin/categories",
        {
          signal: controller.signal,
          fallbackError,
        },
      ),
      fetchJsonSafe<{ logs?: AdminAuditLogRow[] }>(
        "/api/v1/admin/audit-logs?limit=30",
        {
          signal: controller.signal,
          fallbackError,
        },
      ),
    ]);

    if (!isMountedRef.current || reqId !== requestSeqRef.current) {
      return;
    }

    const firstFailure = [overviewRes, bizRes, catRes, logsRes].find(
      (r) => !r.ok,
    );
    if (firstFailure && !firstFailure.ok) {
      if (firstFailure.aborted) {
        return;
      }
      setErrorMsg(firstFailure.message);
      setLoading(false);
      return;
    }

    if (overviewRes.ok && bizRes.ok && catRes.ok && logsRes.ok) {
      setOverview(overviewRes.data);
      setBusinesses(bizRes.data.businesses ?? []);
      setCategories(catRes.data.categories ?? []);
      setAuditLogs(logsRes.data.logs ?? []);
      setErrorMsg(null);
      setLoading(false);
    }
  }, [statusFilter, searchQuery]);

  useEffect(() => {
    isMountedRef.current = true;
    queueMicrotask(() => {
      if (isMountedRef.current) {
        void loadData();
      }
    });
    return () => {
      isMountedRef.current = false;
      abortRef.current?.abort();
      mutationAbortRef.current?.abort();
    };
  }, [loadData]);

  async function handleConfirmStatusChange() {
    if (!targetAction || isMutating) return;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;

    setIsMutating(true);
    setErrorMsg(null);

    const result = await fetchJsonSafe<unknown>(
      `/api/v1/admin/businesses/${targetAction.business.id}/status`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        fallbackError: "Unable to update status.",
        body: JSON.stringify({
          status: targetAction.nextStatus,
          reason: actionReason,
        }),
      },
    );

    if (!isMountedRef.current) return;
    setIsMutating(false);

    if (!result.ok) {
      if (result.aborted) return;
      setErrorMsg(result.message);
      toast({
        title: "Status update failed",
        description: result.message,
        variant: "error",
      });
      return;
    }

    toast({
      title: "Business status updated",
      description: `${targetAction.business.name} is now ${BUSINESS_STATUS_BADGE[targetAction.nextStatus].label}.`,
      variant: "success",
    });
    setTargetAction(null);
    setActionReason("");
    await loadData();
  }

  async function handleCreateCategory(e: React.FormEvent) {
    e.preventDefault();
    if (catSaving) return;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;

    const categoryName = newCatName;
    setCatSaving(true);
    setErrorMsg(null);

    const result = await fetchJsonSafe<unknown>("/api/v1/admin/categories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      fallbackError: "Unable to create category.",
      body: JSON.stringify({
        name: newCatName,
        slug: newCatSlug,
        sortOrder: categories.length + 1,
        isActive: true,
      }),
    });

    if (!isMountedRef.current) return;
    setCatSaving(false);

    if (!result.ok) {
      if (result.aborted) return;
      setErrorMsg(result.message);
      toast({
        title: "Category creation failed",
        description: result.message,
        variant: "error",
      });
      return;
    }

    toast({
      title: "Category created",
      description: `${categoryName} added to directory categories.`,
      variant: "success",
    });
    setNewCatName("");
    setNewCatSlug("");
    await loadData();
  }

  async function handleToggleCategory(cat: Tables<"categories">) {
    if (togglingCategoryId !== null) return;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;

    setTogglingCategoryId(cat.id);
    setErrorMsg(null);

    const result = await fetchJsonSafe<unknown>(
      `/api/v1/admin/categories/${cat.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        fallbackError: "Unable to update category.",
        body: JSON.stringify({ isActive: !cat.is_active }),
      },
    );

    if (!isMountedRef.current) return;
    setTogglingCategoryId(null);

    if (!result.ok) {
      if (result.aborted) return;
      setErrorMsg(result.message);
      toast({
        title: "Category update failed",
        description: result.message,
        variant: "error",
      });
      return;
    }

    toast({
      title: cat.is_active ? "Category disabled" : "Category enabled",
      description: cat.name,
      variant: "success",
    });
    await loadData();
  }

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <span>{errorMsg}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void loadData()}
          >
            Retry
          </Button>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="border-border bg-card">
          <CardHeader className="pb-2">
            <CardDescription>Pending Verification</CardDescription>
            <CardTitle className="text-2xl font-semibold">
              {overview?.businesses.pending ?? 0}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card className="border-border bg-card">
          <CardHeader className="pb-2">
            <CardDescription>Active Businesses</CardDescription>
            <CardTitle className="text-2xl font-semibold text-primary">
              {overview?.businesses.active ?? 0}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card className="border-border bg-card">
          <CardHeader className="pb-2">
            <CardDescription>Suspended</CardDescription>
            <CardTitle className="text-2xl font-semibold">
              {overview?.businesses.suspended ?? 0}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card className="border-border bg-card">
          <CardHeader className="pb-2">
            <CardDescription>Active Categories</CardDescription>
            <CardTitle className="text-2xl font-semibold">
              {overview?.activeCategories ?? 0}
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Tabs defaultValue="businesses" className="space-y-4">
        <TabsList>
          <TabsTrigger value="businesses">Businesses</TabsTrigger>
          <TabsTrigger value="saas">SaaS &amp; Plans</TabsTrigger>
          <TabsTrigger value="categories">Categories</TabsTrigger>
          <TabsTrigger value="payments">Payments</TabsTrigger>
          <TabsTrigger value="audit">Audit Logs</TabsTrigger>
        </TabsList>

        <TabsContent value="saas">
          <AdminSaasTab />
        </TabsContent>

        <TabsContent value="businesses">
          <Card className="border-border bg-card">
            <CardHeader className="space-y-4">
              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                <div>
                  <CardTitle className="text-lg font-semibold">
                    Business Registrations
                  </CardTitle>
                  <CardDescription>
                    Review pending submissions and manage tenant lifecycle.
                  </CardDescription>
                </div>

                <div className="relative w-full sm:w-64">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search name or slug..."
                    className="pl-8"
                    aria-label="Search businesses"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ["pending_verification", "Pending"],
                    ["all", "All"],
                    ["active", "Active"],
                    ["suspended", "Suspended"],
                    ["archived", "Archived"],
                  ] as const
                ).map(([value, label]) => (
                  <Button
                    key={value}
                    type="button"
                    size="sm"
                    variant={statusFilter === value ? "default" : "outline"}
                    onClick={() => setStatusFilter(value)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </CardHeader>

            <CardContent>
              {loading ? (
                <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading businesses...
                </div>
              ) : businesses.length === 0 ? (
                <EmptyState
                  icon={Building2}
                  title="No businesses found"
                  description="No business registrations match your current status filter or search query."
                  action={
                    statusFilter !== "all" || searchQuery ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setStatusFilter("all");
                          setSearchQuery("");
                        }}
                      >
                        Show all businesses
                      </Button>
                    ) : undefined
                  }
                />
              ) : (
                <>
                  <div className="space-y-3 md:hidden">
                    {businesses.map((biz) => {
                      const badge =
                        BUSINESS_STATUS_BADGE[biz.status] ?? {
                          label: biz.status,
                          className: STATUS_BADGE[biz.status],
                        };
                      return (
                        <div
                          key={biz.id}
                          className="rounded-lg border border-border bg-card p-3.5 shadow-xs"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-foreground">
                                {biz.name}
                              </p>
                              <p className="truncate font-mono text-xs text-muted-foreground">
                                /b/{biz.slug} · {biz.timezone}
                              </p>
                            </div>
                            <div className="flex flex-wrap items-center justify-end gap-1.5">
                              <Badge variant="outline" className={badge.className}>
                                {badge.label}
                              </Badge>
                              {biz.status === "active" && (
                                <Badge
                                  variant="outline"
                                  className={
                                    biz.is_published
                                      ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
                                      : "border-border bg-muted text-muted-foreground"
                                  }
                                >
                                  {biz.is_published ? "Published" : "Unpublished"}
                                </Badge>
                              )}
                            </div>
                          </div>
                          <div className="mt-2 border-t border-border/60 pt-2 text-xs text-muted-foreground">
                            <p className="text-foreground">
                              {biz.owner?.full_name || "Owner"} ·{" "}
                              {biz.category?.name ?? "Uncategorized"}
                            </p>
                            {biz.owner?.email && <p>{biz.owner.email}</p>}
                          </div>
                          <div className="mt-3 flex flex-wrap gap-1.5">
                            {biz.status !== "active" && (
                              <Button
                                size="sm"
                                onClick={() =>
                                  setTargetAction({
                                    business: biz,
                                    nextStatus: "active",
                                  })
                                }
                              >
                                Approve
                              </Button>
                            )}
                            {biz.status !== "suspended" && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  setTargetAction({
                                    business: biz,
                                    nextStatus: "suspended",
                                  })
                                }
                              >
                                Suspend
                              </Button>
                            )}
                            {biz.status !== "archived" && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  setTargetAction({
                                    business: biz,
                                    nextStatus: "archived",
                                  })
                                }
                              >
                                Archive
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="hidden overflow-x-auto md:block">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Business</TableHead>
                          <TableHead>Owner</TableHead>
                          <TableHead>Category</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {businesses.map((biz) => {
                          const badge =
                            BUSINESS_STATUS_BADGE[biz.status] ?? {
                              label: biz.status,
                              className: STATUS_BADGE[biz.status],
                            };
                          return (
                            <TableRow key={biz.id}>
                              <TableCell>
                                <div className="font-medium text-foreground">
                                  {biz.name}
                                </div>
                                <div className="font-mono text-xs text-muted-foreground">
                                  /b/{biz.slug} · {biz.timezone}
                                </div>
                              </TableCell>
                              <TableCell>
                                <div className="text-sm">
                                  {biz.owner?.full_name || "Owner"}
                                </div>
                                <div className="text-xs text-muted-foreground">
                                  {biz.owner?.email}
                                </div>
                              </TableCell>
                              <TableCell className="text-sm">
                                {biz.category?.name ?? "—"}
                              </TableCell>
                              <TableCell>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Badge
                                    variant="outline"
                                    className={badge.className}
                                  >
                                    {badge.label}
                                  </Badge>
                                  {biz.status === "active" && (
                                    <Badge
                                      variant="outline"
                                      className={
                                        biz.is_published
                                          ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
                                          : "border-border bg-muted text-muted-foreground"
                                      }
                                    >
                                      {biz.is_published
                                        ? "Published"
                                        : "Unpublished"}
                                    </Badge>
                                  )}
                                </div>
                              </TableCell>
                              <TableCell className="text-right">
                                <div className="inline-flex flex-wrap justify-end gap-1.5">
                                  {biz.status !== "active" && (
                                    <Button
                                      size="sm"
                                      onClick={() =>
                                        setTargetAction({
                                          business: biz,
                                          nextStatus: "active",
                                        })
                                      }
                                    >
                                      Approve
                                    </Button>
                                  )}
                                  {biz.status !== "suspended" && (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() =>
                                        setTargetAction({
                                          business: biz,
                                          nextStatus: "suspended",
                                        })
                                      }
                                    >
                                      Suspend
                                    </Button>
                                  )}
                                  {biz.status !== "archived" && (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() =>
                                        setTargetAction({
                                          business: biz,
                                          nextStatus: "archived",
                                        })
                                      }
                                    >
                                      Archive
                                    </Button>
                                  )}
                                </div>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="categories">
          <div className="grid gap-6 lg:grid-cols-3">
            <Card className="border-border bg-card lg:col-span-2">
              <CardHeader>
                <CardTitle className="text-lg font-semibold">
                  Platform Categories
                </CardTitle>
                <CardDescription>
                  Global service categories available during onboarding and
                  discovery.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Slug</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {categories.map((cat) => (
                      <TableRow key={cat.id}>
                        <TableCell className="font-medium">{cat.name}</TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {cat.slug}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant="outline"
                            className={
                              cat.is_active
                                ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                                : "bg-muted text-muted-foreground"
                            }
                          >
                            {cat.is_active ? "Active" : "Inactive"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={togglingCategoryId !== null}
                            onClick={() => void handleToggleCategory(cat)}
                          >
                            {togglingCategoryId === cat.id
                              ? "Saving..."
                              : cat.is_active
                                ? "Disable"
                                : "Enable"}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            <Card className="border-border bg-card">
              <CardHeader>
                <CardTitle className="text-lg font-semibold">
                  Add Category
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleCreateCategory} className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="cat-name">Category name</Label>
                    <Input
                      id="cat-name"
                      required
                      value={newCatName}
                      onChange={(e) => {
                        setNewCatName(e.target.value);
                        setNewCatSlug(
                          e.target.value
                            .toLowerCase()
                            .trim()
                            .replace(/[^a-z0-9]+/g, "-")
                            .replace(/^-+|-+$/g, ""),
                        );
                      }}
                      placeholder="Dental Clinics"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="cat-slug">Slug</Label>
                    <Input
                      id="cat-slug"
                      required
                      value={newCatSlug}
                      onChange={(e) => setNewCatSlug(e.target.value)}
                      className="font-mono text-sm"
                      placeholder="dental-clinics"
                    />
                  </div>
                  <Button type="submit" className="w-full" disabled={catSaving}>
                    {catSaving ? "Creating..." : "Create category"}
                  </Button>
                </form>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="payments">
          <AdminPaymentsTab />
        </TabsContent>

        <TabsContent value="audit">
          <Card className="border-border bg-card">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg font-semibold">
                <ShieldCheck className="h-5 w-5 text-primary" />
                Platform Audit Trail
              </CardTitle>
              <CardDescription>
                Immutable log of business registrations, approvals, suspensions,
                and category updates.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {auditLogs.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  No audit events recorded yet.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Action</TableHead>
                        <TableHead>Actor</TableHead>
                        <TableHead>Target</TableHead>
                        <TableHead>Timestamp</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {auditLogs.map((log) => (
                        <TableRow key={log.id}>
                          <TableCell className="font-mono text-xs font-medium">
                            {log.action}
                          </TableCell>
                          <TableCell className="text-sm">
                            {log.actor?.email ?? log.actor_id ?? "system"}
                          </TableCell>
                          <TableCell className="font-mono text-xs text-muted-foreground">
                            {log.target_type}:{log.target_id.slice(0, 8)}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {new Date(log.created_at).toLocaleString()}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog
        open={Boolean(targetAction)}
        onOpenChange={(open) => {
          if (!open) {
            setTargetAction(null);
            setActionReason("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {targetAction?.nextStatus === "active"
                ? "Approve business"
                : targetAction?.nextStatus === "suspended"
                  ? "Suspend business"
                  : "Archive business"}
            </DialogTitle>
            <DialogDescription>
              Update status for{" "}
              <span className="font-medium text-foreground">
                {targetAction?.business.name}
              </span>{" "}
              to{" "}
              <span className="font-mono text-xs">
                {targetAction?.nextStatus}
              </span>
              . This action is recorded in the audit log.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <Label htmlFor="admin-reason">Reason / notes (optional)</Label>
            <Textarea
              id="admin-reason"
              rows={3}
              value={actionReason}
              onChange={(e) => setActionReason(e.target.value)}
              placeholder="Optional note recorded in audit logs and sent to the owner."
            />
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setTargetAction(null)}
              disabled={isMutating}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleConfirmStatusChange}
              disabled={isMutating}
            >
              {isMutating ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Updating...
                </>
              ) : (
                "Confirm"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
