import { realSwitchOn } from "@/lib/platform/real-switch";
import { passesTestJobGate } from "@/lib/platform/test-job";

export type BookSlot = { date: string; time: string };

export type BookDayChip = { id: string; label: string; date: string };

export type BookTimeChip = { id: string; label: string };

type Ymd = { year: number; month: number; day: number };

const weekdayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** Clock chips plus Morning and Afternoon. An empty time is a date-only booking. */
export const bookTimeChips: readonly BookTimeChip[] = [
  { id: "07:30", label: "7:30" },
  { id: "08:00", label: "8:00" },
  { id: "09:00", label: "9:00" },
  { id: "10:00", label: "10:00" },
  { id: "11:00", label: "11:00" },
  { id: "12:00", label: "12:00" },
  { id: "13:00", label: "1:00pm" },
  { id: "14:00", label: "2:00pm" },
  { id: "15:00", label: "3:00pm" },
  { id: "morning", label: "Morning" },
  { id: "afternoon", label: "Afternoon" },
];

function melbourneParts(date: Date): Ymd & { weekday: number } {
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).formatToParts(date);
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  const day = Number(parts.find((part) => part.type === "day")?.value);
  const weekdayName = parts.find((part) => part.type === "weekday")?.value ?? "";
  const weekday = weekdayNames.indexOf(weekdayName as (typeof weekdayNames)[number]);
  return { year, month, day, weekday: weekday < 0 ? 0 : weekday };
}

function addDays(ymd: Ymd, days: number): Ymd {
  const utc = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day + days, 12));
  return { year: utc.getUTCFullYear(), month: utc.getUTCMonth() + 1, day: utc.getUTCDate() };
}

function iso(ymd: Ymd): string {
  return `${ymd.year}-${String(ymd.month).padStart(2, "0")}-${String(ymd.day).padStart(2, "0")}`;
}

function parseIso(value: string): Ymd | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function weekdayOf(ymd: Ymd): number {
  return new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day, 12)).getUTCDay();
}

/** "Tue 8 Dec". */
export function bookDayLabel(date: string): string {
  const ymd = parseIso(date);
  if (!ymd) return "";
  const utc = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day, 12));
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    weekday: "short",
    day: "numeric",
    month: "short",
  }).formatToParts(utc);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("weekday")} ${pick("day")} ${pick("month")}`.replace(",", "");
}

function clockLabel(time: string): string {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return "";
  const hour = Number(match[1]);
  const minute = match[2];
  if (hour > 23) return "";
  const suffix = hour >= 12 ? "pm" : "am";
  const hour12 = hour % 12 || 12;
  return `${hour12}:${minute}${suffix}`;
}

/** Tomorrow at 8:00am Melbourne. Sunday moves to Monday. */
export function defaultBookSlot(now = new Date()): BookSlot {
  const today = melbourneParts(now);
  let day = addDays(today, 1);
  if (weekdayOf(day) === 0) day = addDays(day, 1);
  return { date: iso(day), time: "08:00" };
}

const smsClock: Record<string, string> = {
  "7:30": "07:30",
  "8:00": "08:00",
  "8am": "08:00",
  "9:00": "09:00",
  "9am": "09:00",
  "10:00": "10:00",
  "10am": "10:00",
  "11:00": "11:00",
  "12:00": "12:00",
  "1:00pm": "13:00",
  "1pm": "13:00",
  "2:00pm": "14:00",
  "2pm": "14:00",
  "3:00pm": "15:00",
  "after 4pm": "16:00",
  morning: "morning",
  afternoon: "afternoon",
};

/** A clock, Morning, Afternoon, or blank. Anything else is rejected. */
export function normaliseBookTime(value: string): string | null {
  const text = value.trim().toLowerCase().replace(/\s+/g, "");
  if (!text) return "";
  if (text === "morning" || text === "afternoon") return text;
  const named = smsClock[text] ?? smsClock[value.trim().toLowerCase()];
  if (named) return named;
  const match = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function dateFromDayKey(key: string, now: Date): string {
  const today = melbourneParts(now);
  if (key === "today") return iso(today);
  if (key === "tomorrow") return iso(addDays(today, 1));
  const names = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const target = names.indexOf(key);
  if (target < 0) return "";
  const delta = (target - today.weekday + 7) % 7;
  return iso(addDays(today, delta));
}

function slotFromStamp(value: string): BookSlot | null {
  const match = /(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(value.trim());
  if (!match) return null;
  return { date: match[1]!, time: match[2] && match[3] ? `${match[2]}:${match[3]}` : "" };
}

/**
 * Prefer a time Pat already picked (SMS chip or a proposed stamp), then the job's scheduled time.
 * Otherwise tomorrow at 8:00am Melbourne, moving Sunday to Monday.
 */
export function suggestBookSlot(input: { scheduled?: string; proposedDate?: string; proposedTime?: string; dayKey?: string; timeLabel?: string } = {}, now = new Date()): BookSlot {
  const fromChip = input.dayKey ? dateFromDayKey(input.dayKey, now) : "";
  const chipTime = input.timeLabel ? normaliseBookTime(input.timeLabel) : "";
  if (fromChip) return { date: fromChip, time: chipTime ?? "" };
  const proposedDate = (input.proposedDate ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(proposedDate)) {
    const proposedTime = input.proposedTime ? normaliseBookTime(input.proposedTime) : "";
    return { date: proposedDate, time: proposedTime ?? "" };
  }
  const scheduled = slotFromStamp(input.scheduled ?? "");
  if (scheduled) return scheduled;
  return defaultBookSlot(now);
}

/** Today, Tomorrow, then the next five weekdays, labelled like "Tue 8 Dec". */
export function bookDayChips(now = new Date()): BookDayChip[] {
  const today = melbourneParts(now);
  const tomorrow = addDays(today, 1);
  const chips: BookDayChip[] = [
    { id: "today", label: "Today", date: iso(today) },
    { id: "tomorrow", label: "Tomorrow", date: iso(tomorrow) },
  ];
  const seen = new Set(chips.map((chip) => chip.date));
  let cursor = tomorrow;
  let found = 0;
  for (let step = 0; found < 5 && step < 14; step += 1) {
    cursor = addDays(cursor, 1);
    if (weekdayOf(cursor) === 0 || weekdayOf(cursor) === 6) continue;
    const date = iso(cursor);
    if (seen.has(date)) continue;
    seen.add(date);
    found += 1;
    chips.push({ id: date, label: bookDayLabel(date), date });
  }
  return chips;
}

export function bookingSummary(slot: BookSlot): string {
  const day = bookDayLabel(slot.date);
  if (!day) return "Booking: choose a date";
  if (!slot.time) return `Booking: ${day}`;
  if (slot.time === "morning") return `Booking: ${day}, Morning`;
  if (slot.time === "afternoon") return `Booking: ${day}, Afternoon`;
  const clock = clockLabel(slot.time);
  return clock ? `Booking: ${day}, ${clock}` : `Booking: ${day}`;
}

export function bookPageHref(input: { jobId: string; dayKey?: string; timeLabel?: string; scheduled?: string }, now = new Date()): string {
  const slot = suggestBookSlot({ scheduled: input.scheduled, dayKey: input.dayKey, timeLabel: input.timeLabel }, now);
  const params = new URLSearchParams({ date: slot.date, time: slot.time });
  return `/internal/book/${encodeURIComponent(input.jobId)}?${params.toString()}`;
}

export function contactingTenantStatus(status: string): boolean {
  return /contacting tenant/i.test(status);
}

export const realBookingTapMessage = "Booking real jobs isn't switched on yet";

/** Test jobs can book while the guard is on. Real jobs can book when PLATFORM_REAL_CALENDAR is 1. */
export function bookingConfirmAllowed(phone: string, env: object = process.env): { allowed: boolean; note: string } {
  if (passesTestJobGate(phone, env) || realSwitchOn(env, "calendar")) return { allowed: true, note: "" };
  return { allowed: false, note: "Read only. Only the test job can be booked. Nothing was saved." };
}
