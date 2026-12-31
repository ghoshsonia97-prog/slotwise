"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import {
  CheckCircle2,
  Loader2,
  Lock,
  Pencil,
  Plus,
  Wrench,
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
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { SERVICE_MODE_LABELS } from "@/lib/constants/business";
import {
  createServiceSchema,
  type CreateServiceFormValues,
  type CreateServiceInput,
} from "@/schemas/business";
import type { Tables } from "@/types/database";

interface ServicesManagerProps {
  businessId: string;
  isVerified: boolean;
  isOwner: boolean;
  initialServices: Tables<"services">[];
}

export function ServicesManager({
  businessId,
  isVerified,
  isOwner,
  initialServices,
}: ServicesManagerProps) {
  const router = useRouter();
  const { toast } = useToast();
  const canManage = isVerified && isOwner;

  const [services, setServices] = useState<Tables<"services">[]>(initialServices);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingService, setEditingService] =
    useState<Tables<"services"> | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<CreateServiceFormValues, unknown, CreateServiceInput>({
    resolver: zodResolver(createServiceSchema),
    defaultValues: {
      name: "",
      description: "",
      durationMinutes: 30,
      bufferBeforeMinutes: 0,
      bufferAfterMinutes: 5,
      price: 0,
      currency: "INR",
      mode: "both",
      queuePrefix: "A",
      isActive: true,
    },
  });

  function openCreateDialog() {
    setEditingService(null);
    setActionError(null);
    reset({
      name: "",
      description: "",
      durationMinutes: 30,
      bufferBeforeMinutes: 0,
      bufferAfterMinutes: 5,
      price: 0,
      currency: "INR",
      mode: "both",
      queuePrefix: "A",
      isActive: true,
    });
    setDialogOpen(true);
  }

  function openEditDialog(service: Tables<"services">) {
    setEditingService(service);
    setActionError(null);
    reset({
      name: service.name,
      description: service.description ?? "",
      durationMinutes: service.duration_minutes,
      bufferBeforeMinutes: service.buffer_before_minutes,
      bufferAfterMinutes: service.buffer_after_minutes,
      price: Number(service.price),
      currency: service.currency,
      mode: service.mode,
      queuePrefix: service.queue_prefix,
      isActive: service.is_active,
    });
    setDialogOpen(true);
  }

  async function onSubmit(values: CreateServiceInput) {
    setActionError(null);
    setActionSuccess(null);

    const url = editingService
      ? `/api/v1/businesses/${businessId}/services/${editingService.id}`
      : `/api/v1/businesses/${businessId}/services`;
    const method = editingService ? "PATCH" : "POST";

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
    } catch {
      setActionError("Network error while saving service.");
      return;
    }

    const json = await response.json().catch(() => null);
    if (!response.ok) {
      const issues = json?.error?.details?.issues as
        | Record<string, string[] | undefined>
        | undefined;
      if (issues && typeof issues === "object") {
        for (const [field, messages] of Object.entries(issues)) {
          if (Array.isArray(messages) && typeof messages[0] === "string") {
            setError(field as keyof CreateServiceFormValues, {
              type: "server",
              message: messages[0],
            });
          }
        }
      }
      setActionError(json?.error?.message ?? "Unable to save service.");
      return;
    }

    const saved = json.data.service as Tables<"services">;
    setServices((prev) =>
      editingService
        ? prev.map((s) => (s.id === saved.id ? saved : s))
        : [...prev, saved],
    );
    setDialogOpen(false);
    const successText = editingService
      ? "Service updated."
      : "Service added to your catalog.";
    setActionSuccess(successText);
    toast({
      title: editingService ? "Service updated" : "Service created",
      description: `${saved.name} is saved to your catalog.`,
      variant: "success",
    });
    router.refresh();
  }

  async function handleToggleActive(service: Tables<"services">) {
    if (!canManage) return;
    setActionError(null);
    setActionSuccess(null);
    setTogglingId(service.id);

    try {
      const response = await fetch(
        `/api/v1/businesses/${businessId}/services/${service.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ isActive: !service.is_active }),
        },
      );
      const json = await response.json().catch(() => null);
      if (!response.ok) {
        const msg = json?.error?.message ?? "Unable to update service.";
        setActionError(msg);
        toast({ title: "Update failed", description: msg, variant: "error" });
        return;
      }
      const updated = json.data.service as Tables<"services">;
      setServices((prev) =>
        prev.map((s) => (s.id === updated.id ? updated : s)),
      );
      const toggleText = updated.is_active
        ? "Service activated."
        : "Service paused.";
      setActionSuccess(toggleText);
      toast({
        title: toggleText,
        description: updated.name,
        variant: "success",
      });
      router.refresh();
    } catch {
      setActionError("Network error while updating service.");
      toast({
        title: "Network error",
        description: "Unable to reach the server.",
        variant: "error",
      });
    } finally {
      setTogglingId(null);
    }
  }

  return (
    <div className="space-y-4">
      {actionError && !dialogOpen && (
        <div
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {actionError}
        </div>
      )}

      {actionSuccess && (
        <p
          role="status"
          className="flex items-center gap-2 rounded-md border border-primary/25 bg-accent px-4 py-3 text-sm text-foreground"
        >
          <CheckCircle2 className="h-4 w-4 text-primary" />
          {actionSuccess}
        </p>
      )}

      <Card className="border-border bg-card">
        <CardHeader className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div>
            <CardTitle className="flex items-center gap-2 text-lg font-semibold">
              <Wrench className="h-4 w-4 text-primary" />
              Service Catalog
            </CardTitle>
            <CardDescription>
              Define appointment durations, buffers, pricing, and walk-in queue
              prefixes.
            </CardDescription>
          </div>
          {canManage ? (
            <Button size="sm" onClick={openCreateDialog}>
              <Plus className="mr-1.5 h-4 w-4" />
              Add Service
            </Button>
          ) : (
            <Button size="sm" variant="outline" disabled>
              <Lock className="mr-1.5 h-3.5 w-3.5" />
              {isVerified ? "Owner Required" : "Verification Required"}
            </Button>
          )}
        </CardHeader>

        <CardContent>
          {services.length === 0 ? (
            <EmptyState
              icon={Wrench}
              title="No services configured yet"
              description={
                canManage
                  ? "Create your first service so customers can book appointments or join your queue."
                  : "Service management unlocks once your business is verified by a platform administrator."
              }
              action={
                canManage ? (
                  <Button size="sm" variant="outline" onClick={openCreateDialog}>
                    Create your first service
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {services.map((service) => (
                <div
                  key={service.id}
                  className="flex flex-col justify-between rounded-lg border border-border bg-background/60 p-4 transition-colors hover:border-primary/30"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-medium text-foreground">
                          {service.name}
                        </p>
                        <p className="tabular-nums text-xs text-muted-foreground">
                          {service.duration_minutes} min · Prefix{" "}
                          <span className="font-mono">
                            {service.queue_prefix}
                          </span>{" "}
                          · {SERVICE_MODE_LABELS[service.mode]}
                        </p>
                      </div>
                      <Badge
                        variant="outline"
                        className={
                          service.is_active
                            ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
                            : "bg-muted text-muted-foreground"
                        }
                      >
                        {service.is_active ? "Active" : "Paused"}
                      </Badge>
                    </div>
                    {service.description && (
                      <p className="text-xs text-muted-foreground">
                        {service.description}
                      </p>
                    )}
                    <p className="text-xs font-medium text-foreground">
                      {Number(service.price).toFixed(2)} {service.currency}
                    </p>
                  </div>

                  {canManage && (
                    <div className="mt-3 flex flex-wrap gap-2 border-t border-border pt-3">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => openEditDialog(service)}
                      >
                        <Pencil className="mr-1.5 h-3.5 w-3.5" />
                        Edit
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={togglingId === service.id}
                        onClick={() => handleToggleActive(service)}
                      >
                        {togglingId === service.id
                          ? "Updating..."
                          : service.is_active
                            ? "Pause"
                            : "Activate"}
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editingService ? "Edit Service" : "Add New Service"}
            </DialogTitle>
            <DialogDescription>
              Configure service duration, pricing, and booking mode.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-4">
            {actionError && (
              <div
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              >
                {actionError}
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="svc-name">Service name</Label>
              <Input
                id="svc-name"
                type="text"
                placeholder="Initial Consultation"
                {...register("name")}
              />
              {errors.name && (
                <p className="text-xs text-destructive">{errors.name.message}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="svc-desc">Description (optional)</Label>
              <Textarea
                id="svc-desc"
                rows={2}
                placeholder="What is included in this visit..."
                {...register("description")}
              />
              {errors.description && (
                <p className="text-xs text-destructive">
                  {errors.description.message}
                </p>
              )}
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="svc-duration">Duration (min)</Label>
                <Input
                  id="svc-duration"
                  type="number"
                  {...register("durationMinutes")}
                />
                {errors.durationMinutes && (
                  <p className="text-xs text-destructive">
                    {errors.durationMinutes.message}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="svc-buf-before">Buffer before</Label>
                <Input
                  id="svc-buf-before"
                  type="number"
                  {...register("bufferBeforeMinutes")}
                />
                {errors.bufferBeforeMinutes && (
                  <p className="text-xs text-destructive">
                    {errors.bufferBeforeMinutes.message}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="svc-buf-after">Buffer after</Label>
                <Input
                  id="svc-buf-after"
                  type="number"
                  {...register("bufferAfterMinutes")}
                />
                {errors.bufferAfterMinutes && (
                  <p className="text-xs text-destructive">
                    {errors.bufferAfterMinutes.message}
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="svc-price">Price</Label>
                <Input
                  id="svc-price"
                  type="number"
                  step="0.01"
                  {...register("price")}
                />
                {errors.price && (
                  <p className="text-xs text-destructive">
                    {errors.price.message}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="svc-currency">Currency</Label>
                <Input
                  id="svc-currency"
                  type="text"
                  maxLength={3}
                  {...register("currency")}
                />
                {errors.currency && (
                  <p className="text-xs text-destructive">
                    {errors.currency.message}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="svc-prefix">Queue prefix</Label>
                <Input
                  id="svc-prefix"
                  type="text"
                  maxLength={3}
                  {...register("queuePrefix")}
                />
                {errors.queuePrefix && (
                  <p className="text-xs text-destructive">
                    {errors.queuePrefix.message}
                  </p>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="svc-mode">Availability mode</Label>
              <select
                id="svc-mode"
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs"
                {...register("mode")}
              >
                <option value="both">Appointments &amp; walk-in queue</option>
                <option value="appointment_only">Appointments only</option>
                <option value="queue_only">Walk-in queue only</option>
              </select>
              {errors.mode && (
                <p className="text-xs text-destructive">
                  {errors.mode.message}
                </p>
              )}
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Saving...
                  </>
                ) : editingService ? (
                  "Save Changes"
                ) : (
                  "Create Service"
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
