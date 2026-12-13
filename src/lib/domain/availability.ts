import type { ServiceMode } from "@/types/database";

export interface AvailabilitySlot {
  startAt: string;
  endAt: string;
  localStart: string;
  localEnd: string;
  label: string;
  availableStaffIds: string[];
}

export interface ComputeAvailabilityInput {
  date: string;
  timezone: string;
  slotIntervalMinutes: number;
  minBookingNoticeMinutes: number;
  maxBookingAdvanceDays: number;
  service: {
    id: string;
    duration_minutes: number;
    buffer_before_minutes: number;
    buffer_after_minutes: number;
    mode: ServiceMode;
  };
  hoursForDay: {
    is_closed: boolean;
    open_time: string | null;
    close_time: string | null;
  } | null;
  isClosedDate: boolean;
  staffMembers: Array<{ id: string }>;
  assignedStaffIdsForService: string[];
  staffSchedulesForDay: Array<{
    staff_id: string;
    start_time: string;
    end_time: string;
  }>;
  staffIdsWithAnySchedule: Set<string>;
  staffTimeOff: Array<{
    staff_id: string;
    start_at: string;
    end_at: string;
  }>;
  existingAppointments: Array<{
    staff_id: string;
    blocked_start_at: string;
    blocked_end_at: string;
  }>;
  staffIdFilter?: string | null;
  now?: Date;
}

function getDateTimePartsInZone(date: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") {
      map[p.type] = p.value;
    }
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour === "24" ? "0" : map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

/**
 * Converts a local calendar date (`YYYY-MM-DD`) and minute offset from midnight
 * in an IANA timezone to the exact UTC Date, respecting DST transitions.
 */
export function localMinutesToUtcDate(
  dateStr: string,
  minutesFromMidnight: number,
  timeZone: string,
): Date | null {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return null;

  const hour = Math.floor(minutesFromMidnight / 60);
  const minute = minutesFromMidnight % 60;
  const targetUtcLike = Date.UTC(y, m - 1, d, hour, minute, 0, 0);

  let guess = targetUtcLike;
  for (let i = 0; i < 3; i++) {
    const observed = getDateTimePartsInZone(new Date(guess), timeZone);
    const observedUtcLike = Date.UTC(
      observed.year,
      observed.month - 1,
      observed.day,
      observed.hour,
      observed.minute,
      observed.second,
    );
    const diff = observedUtcLike - targetUtcLike;
    if (diff === 0) break;
    guess -= diff;
  }

  const finalDate = new Date(guess);
  const verify = getDateTimePartsInZone(finalDate, timeZone);
  if (
    verify.year !== y ||
    verify.month !== m ||
    verify.day !== d ||
    verify.hour !== hour ||
    verify.minute !== minute
  ) {
    // Non-existent wall time during spring-forward DST gap
    return null;
  }

  return finalDate;
}

export function getDayOfWeekFromIsoDate(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function getLocalIsoDate(timeZone: string, date: Date = new Date()): string {
  const p = getDateTimePartsInZone(date, timeZone);
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function addDaysToIsoDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

export function getLocalDayUtcBounds(dateStr: string, timeZone: string) {
  const start = localMinutesToUtcDate(dateStr, 0, timeZone);
  const nextDate = addDaysToIsoDate(dateStr, 1);
  const end = localMinutesToUtcDate(nextDate, 0, timeZone);
  return {
    startIso: start ? start.toISOString() : `${dateStr}T00:00:00.000Z`,
    endIso: end ? end.toISOString() : `${nextDate}T00:00:00.000Z`,
  };
}

function parseTimeToMinutes(timeStr: string | null | undefined): number | null {
  if (!timeStr) return null;
  const [hh, mm] = timeStr.split(":").map(Number);
  if (Number.isNaN(hh) || Number.isNaN(mm)) return null;
  return hh * 60 + mm;
}

function formatHHMM(minutes: number): string {
  const hh = Math.floor(minutes / 60);
  const mm = minutes % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function formatSlotLabel(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

export function computeAvailableSlots(
  input: ComputeAvailabilityInput,
): AvailabilitySlot[] {
  if (input.service.mode === "queue_only") {
    return [];
  }

  if (
    input.isClosedDate ||
    !input.hoursForDay ||
    input.hoursForDay.is_closed
  ) {
    return [];
  }

  const openMinutes = parseTimeToMinutes(input.hoursForDay.open_time);
  const closeMinutes = parseTimeToMinutes(input.hoursForDay.close_time);
  if (
    openMinutes === null ||
    closeMinutes === null ||
    closeMinutes <= openMinutes
  ) {
    return [];
  }

  const hasServiceStaffAssignments = input.assignedStaffIdsForService.length > 0;
  const assignedSet = new Set(input.assignedStaffIdsForService);

  let eligibleStaff = input.staffMembers.filter((m) =>
    hasServiceStaffAssignments ? assignedSet.has(m.id) : true,
  );

  if (input.staffIdFilter) {
    eligibleStaff = eligibleStaff.filter((m) => m.id === input.staffIdFilter);
  }

  if (eligibleStaff.length === 0) {
    return [];
  }

  const now = input.now ?? new Date();
  const minStartMs =
    now.getTime() + input.minBookingNoticeMinutes * 60 * 1000;
  const maxStartMs =
    now.getTime() + input.maxBookingAdvanceDays * 24 * 60 * 60 * 1000;

  const scheduleRangesByStaff = new Map<
    string,
    Array<{ startMin: number; endMin: number }>
  >();
  for (const row of input.staffSchedulesForDay) {
    const startMin = parseTimeToMinutes(row.start_time);
    const endMin = parseTimeToMinutes(row.end_time);
    if (startMin !== null && endMin !== null && endMin > startMin) {
      const list = scheduleRangesByStaff.get(row.staff_id) ?? [];
      list.push({ startMin, endMin });
      scheduleRangesByStaff.set(row.staff_id, list);
    }
  }

  const timeOffByStaff = new Map<
    string,
    Array<{ startMs: number; endMs: number }>
  >();
  for (const off of input.staffTimeOff) {
    const list = timeOffByStaff.get(off.staff_id) ?? [];
    list.push({
      startMs: new Date(off.start_at).getTime(),
      endMs: new Date(off.end_at).getTime(),
    });
    timeOffByStaff.set(off.staff_id, list);
  }

  const bookedByStaff = new Map<
    string,
    Array<{ startMs: number; endMs: number }>
  >();
  for (const apt of input.existingAppointments) {
    const list = bookedByStaff.get(apt.staff_id) ?? [];
    list.push({
      startMs: new Date(apt.blocked_start_at).getTime(),
      endMs: new Date(apt.blocked_end_at).getTime(),
    });
    bookedByStaff.set(apt.staff_id, list);
  }

  const slots: AvailabilitySlot[] = [];
  const step = Math.max(5, input.slotIntervalMinutes);
  const duration = input.service.duration_minutes;

  for (
    let slotStartMin = openMinutes;
    slotStartMin + duration <= closeMinutes;
    slotStartMin += step
  ) {
    const slotEndMin = slotStartMin + duration;
    const startUtc = localMinutesToUtcDate(
      input.date,
      slotStartMin,
      input.timezone,
    );
    const endUtc = localMinutesToUtcDate(
      input.date,
      slotEndMin,
      input.timezone,
    );

    if (!startUtc || !endUtc) {
      continue;
    }

    const startMs = startUtc.getTime();
    const endMs = endUtc.getTime();

    if (startMs < minStartMs || startMs > maxStartMs) {
      continue;
    }

    const blockedStartMs =
      startMs - input.service.buffer_before_minutes * 60 * 1000;
    const blockedEndMs =
      endMs + input.service.buffer_after_minutes * 60 * 1000;

    const availableStaffIds: string[] = [];

    for (const staff of eligibleStaff) {
      if (input.staffIdsWithAnySchedule.has(staff.id)) {
        const shifts = scheduleRangesByStaff.get(staff.id) ?? [];
        const withinShift = shifts.some(
          (sh) => slotStartMin >= sh.startMin && slotEndMin <= sh.endMin,
        );
        if (!withinShift) continue;
      }

      const offs = timeOffByStaff.get(staff.id) ?? [];
      const hasTimeOffConflict = offs.some(
        (o) => o.startMs < blockedEndMs && o.endMs > blockedStartMs,
      );
      if (hasTimeOffConflict) continue;

      const apts = bookedByStaff.get(staff.id) ?? [];
      const hasBookingConflict = apts.some(
        (a) => a.startMs < blockedEndMs && a.endMs > blockedStartMs,
      );
      if (hasBookingConflict) continue;

      availableStaffIds.push(staff.id);
    }

    if (availableStaffIds.length > 0) {
      slots.push({
        startAt: startUtc.toISOString(),
        endAt: endUtc.toISOString(),
        localStart: formatHHMM(slotStartMin),
        localEnd: formatHHMM(slotEndMin),
        label: formatSlotLabel(startUtc, input.timezone),
        availableStaffIds,
      });
    }
  }

  return slots;
}
