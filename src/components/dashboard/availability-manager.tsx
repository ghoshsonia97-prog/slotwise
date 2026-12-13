"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  CalendarOff,
  CheckCircle2,
  Clock,
  Loader2,
  Lock,
  Plus,
  Trash2,
} from "lucide-react";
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
import { DAY_NAMES } from "@/lib/constants/business";
import type { Tables } from "@/types/database";

interface AvailabilityManagerProps {
  businessId: string;
  timezone: string;
  isVerified: boolean;
  isOwner: boolean;
  initialHours: Array<
    Pick<
      Tables<"business_hours">,
      "day_of_week" | "is_closed" | "open_time" | "close_time"
    >
  >;
  initialClosures: Array<
    Pick<Tables<"business_closures">, "id" | "closure_date" | "reason">
  >;
}

interface DayHourState {
  dayOfWeek: number;
  isClosed: boolean;
  openTime: string;
  closeTime: string;
}

function buildInitialWeek(
  rows: AvailabilityManagerProps["initialHours"],
): DayHourState[] {
  const byDay = new Map(rows.map((r) => [r.day_of_week, r]));
  return DAY_NAMES.map((_, day) => {
    const row = byDay.get(day);
    return {
      dayOfWeek: day,
      isClosed: row ? row.is_closed : day === 0 || day === 6,
      openTime: row?.open_time ? row.open_time.slice(0, 5) : "09:00",
      closeTime: row?.close_time ? row.close_time.slice(0, 5) : "17:00",
    };
  });
}

export function AvailabilityManager({
  businessId,
  timezone,
  isVerified,
  isOwner,
  initialHours,
  initialClosures,
}: AvailabilityManagerProps) {
  const router = useRouter();
  const { toast } = useToast();
  const canManage = isVerified && isOwner;

  const [hours, setHours] = useState<DayHourState[]>(() =>
    buildInitialWeek(initialHours),
  );
  const [closures, setClosures] = useState(initialClosures);
  const [savingHours, setSavingHours] = useState(false);
  const [hoursError, setHoursError] = useState<string | null>(null);
  const [hoursSuccess, setHoursSuccess] = useState<string | null>(null);

  const [closureDate, setClosureDate] = useState("");
  const [closureReason, setClosureReason] = useState("");
  const [savingClosure, setSavingClosure] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [closureError, setClosureError] = useState<string | null>(null);

  function updateDay(dayOfWeek: number, patch: Partial<DayHourState>) {
    setHours((prev) =>
      prev.map((d) => (d.dayOfWeek === dayOfWeek ? { ...d, ...patch } : d)),
    );
  }

  async function handleSaveHours() {
    if (!canManage) return;
    setHoursError(null);
    setHoursSuccess(null);
    setSavingHours(true);

    try {
      const response = await fetch(`/api/v1/businesses/${businessId}/hours`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          hours: hours.map((h) => ({
            dayOfWeek: h.dayOfWeek,
            isClosed: h.isClosed,
            openTime: h.isClosed ? null : h.openTime,
            closeTime: h.isClosed ? null : h.closeTime,
          })),
        }),
      });
      const json = await response.json().catch(() => null);
      if (!response.ok) {
        const msg =
          json?.error?.message ?? "Unable to save operating hours.";
        setHoursError(msg);
        toast({ title: "Save failed", description: msg, variant: "error" });
        return;
      }
      setHoursSuccess("Weekly operating hours saved.");
      toast({
        title: "Hours saved",
        description: `Operating schedule updated for ${timezone}.`,
        variant: "success",
      });
      router.refresh();
    } catch {
      setHoursError("Network error while saving operating hours.");
    } finally {
      setSavingHours(false);
    }
  }

  async function handleAddClosure(e: React.FormEvent) {
    e.preventDefault();
    if (!canManage) return;
    setClosureError(null);

    if (!closureDate) {
      setClosureError("Select a closure date.");
      return;
    }

    setSavingClosure(true);
    try {
      const response = await fetch(`/api/v1/businesses/${businessId}/closures`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          closureDate,
          reason: closureReason.trim() || null,
        }),
      });
      const json = await response.json().catch(() => null);
      if (!response.ok) {
        const msg = json?.error?.message ?? "Unable to add closure.";
        setClosureError(msg);
        toast({ title: "Closure failed", description: msg, variant: "error" });
        return;
      }
      setClosures((prev) =>
        [...prev, json.data.closure].sort((a, b) =>
          a.closure_date.localeCompare(b.closure_date),
        ),
      );
      toast({
        title: "Closure scheduled",
        description: closureDate,
        variant: "success",
      });
      setClosureDate("");
      setClosureReason("");
      router.refresh();
    } catch {
      setClosureError("Network error while adding closure.");
    } finally {
      setSavingClosure(false);
    }
  }

  async function handleDeleteClosure(closureId: string) {
    if (!canManage) return;
    setClosureError(null);
    setRemovingId(closureId);
    try {
      const response = await fetch(
        `/api/v1/businesses/${businessId}/closures/${closureId}`,
        { method: "DELETE" },
      );
      const json = await response.json().catch(() => null);
      if (!response.ok) {
        const msg = json?.error?.message ?? "Unable to remove closure.";
        setClosureError(msg);
        toast({ title: "Remove failed", description: msg, variant: "error" });
        return;
      }
      setClosures((prev) => prev.filter((c) => c.id !== closureId));
      toast({
        title: "Closure removed",
        variant: "info",
      });
      router.refresh();
    } catch {
      setClosureError("Network error while removing closure.");
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card className="border-border bg-card lg:col-span-2">
        <CardHeader className="flex flex-row items-start justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-lg font-semibold">
              <Clock className="h-4 w-4 text-primary" />
              Weekly Operating Hours
            </CardTitle>
            <CardDescription>
              Hours apply in your business timezone ({timezone}).
            </CardDescription>
          </div>
          {!canManage && (
            <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
              <Lock className="h-3.5 w-3.5" />
              {isVerified ? "Owner only" : "Verified businesses only"}
            </span>
          )}
        </CardHeader>

        <CardContent className="space-y-3">
          {hoursError && (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {hoursError}
            </div>
          )}
          {hoursSuccess && (
            <p
              role="status"
              className="flex items-center gap-2 rounded-md border border-primary/25 bg-accent px-3 py-2 text-sm text-foreground"
            >
              <CheckCircle2 className="h-4 w-4 text-primary" />
              {hoursSuccess}
            </p>
          )}

          <div className="divide-y divide-border rounded-md border border-border">
            {hours.map((day) => (
              <div
                key={day.dayOfWeek}
                className="flex flex-col justify-between gap-3 px-3 py-2.5 sm:flex-row sm:items-center"
              >
                <div className="flex items-center gap-3">
                  <input
                    id={`day-open-${day.dayOfWeek}`}
                    type="checkbox"
                    disabled={!canManage}
                    checked={!day.isClosed}
                    onChange={(e) =>
                      updateDay(day.dayOfWeek, { isClosed: !e.target.checked })
                    }
                    className="h-4 w-4 rounded border-input accent-primary"
                  />
                  <label
                    htmlFor={`day-open-${day.dayOfWeek}`}
                    className="w-24 text-sm font-medium text-foreground"
                  >
                    {DAY_NAMES[day.dayOfWeek]}
                  </label>
                </div>

                {day.isClosed ? (
                  <span className="text-xs font-medium text-muted-foreground">
                    Closed
                  </span>
                ) : (
                  <div className="flex items-center gap-2">
                    <Input
                      type="time"
                      aria-label={`${DAY_NAMES[day.dayOfWeek]} opening time`}
                      disabled={!canManage}
                      value={day.openTime}
                      onChange={(e) =>
                        updateDay(day.dayOfWeek, { openTime: e.target.value })
                      }
                      className="h-8 w-32 text-xs"
                    />
                    <span className="text-xs text-muted-foreground">to</span>
                    <Input
                      type="time"
                      aria-label={`${DAY_NAMES[day.dayOfWeek]} closing time`}
                      disabled={!canManage}
                      value={day.closeTime}
                      onChange={(e) =>
                        updateDay(day.dayOfWeek, { closeTime: e.target.value })
                      }
                      className="h-8 w-32 text-xs"
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        </CardContent>

        <CardFooter className="border-t border-border pt-4">
          {canManage ? (
            <Button
              type="button"
              disabled={savingHours}
              onClick={handleSaveHours}
            >
              {savingHours ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Saving...
                </>
              ) : (
                "Save Operating Hours"
              )}
            </Button>
          ) : (
            <p className="text-xs text-muted-foreground">
              {isVerified
                ? "Only business owners can edit operating hours."
                : "Editing operating hours unlocks once your business is verified."}
            </p>
          )}
        </CardFooter>
      </Card>

      <Card className="border-border bg-card">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg font-semibold">
            <CalendarOff className="h-4 w-4 text-primary" />
            Holiday &amp; Special Closures
          </CardTitle>
          <CardDescription>
            Block specific calendar dates when the business is closed.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          {closureError && (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {closureError}
            </div>
          )}

          {canManage && (
            <form onSubmit={handleAddClosure} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="closure-date">Closure date</Label>
                <Input
                  id="closure-date"
                  type="date"
                  value={closureDate}
                  onChange={(e) => setClosureDate(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="closure-reason">Reason (optional)</Label>
                <Input
                  id="closure-reason"
                  type="text"
                  placeholder="Public holiday"
                  value={closureReason}
                  onChange={(e) => setClosureReason(e.target.value)}
                />
              </div>
              <Button
                type="submit"
                size="sm"
                className="w-full"
                disabled={savingClosure}
              >
                {savingClosure ? (
                  <>
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    Adding...
                  </>
                ) : (
                  <>
                    <Plus className="mr-1.5 h-3.5 w-3.5" />
                    Add Closure Date
                  </>
                )}
              </Button>
            </form>
          )}

          <div className="border-t border-border pt-3">
            {closures.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No special closures scheduled.
              </p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {closures.map((c) => (
                  <li
                    key={c.id}
                    className="flex items-center justify-between gap-2 py-2"
                  >
                    <div>
                      <p className="font-mono text-xs font-medium text-foreground">
                        {c.closure_date}
                      </p>
                      {c.reason && (
                        <p className="text-xs text-muted-foreground">
                          {c.reason}
                        </p>
                      )}
                    </div>
                    {canManage && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Remove closure on ${c.closure_date}`}
                        disabled={removingId === c.id}
                        onClick={() => handleDeleteClosure(c.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
