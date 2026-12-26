import { melbourneDateTime } from "@/lib/platform/calendar/zone";
import { DEFAULT_BOOKING_TIMEZONE } from "@/lib/platform/bookings/card/types";

function instant(iso: string): Date | null {
  const normalized = parseBookingInstant(iso);
  if (!normalized) return null;
  return new Date(normalized);
}

function clock(date: Date, timeZone: string): string {
  const formatted = new Intl.DateTimeFormat("en-AU", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
  return formatted.replace(/\s*am$/i, " AM").replace(/\s*pm$/i, " PM");
}

function longDay(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("weekday")} ${pick("day")} ${pick("month")}`;
}

/** AEDT or AEST for Australia/Melbourne. Other zones keep their short name. */
export function bookingTimezoneAbbreviation(iso: string, timeZone = DEFAULT_BOOKING_TIMEZONE): string {
  const date = instant(iso);
  if (!date) return timeZone === DEFAULT_BOOKING_TIMEZONE ? "AEST" : timeZone;
  const short = new Intl.DateTimeFormat("en-AU", {
    timeZone,
    timeZoneName: "short",
  }).formatToParts(date).find((part) => part.type === "timeZoneName")?.value ?? "";
  if (short === "AEDT" || short === "AEST") return short;
  if (timeZone === DEFAULT_BOOKING_TIMEZONE) {
    const offset = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "shortOffset",
    }).formatToParts(date).find((part) => part.type === "timeZoneName")?.value ?? "";
    return /GMT\+11|UTC\+11|\+11/.test(offset) ? "AEDT" : "AEST";
  }
  return short || timeZone;
}

/** Melbourne wording for a booked window, including AEDT/AEST. */
export function formatBookingWhen(startIso: string, endIso: string, timeZone = DEFAULT_BOOKING_TIMEZONE): string {
  const start = instant(startIso);
  if (!start) return "";
  const zone = timeZone.trim() || DEFAULT_BOOKING_TIMEZONE;
  const abbreviation = bookingTimezoneAbbreviation(startIso, zone);
  const begin = `${longDay(start, zone)}, ${clock(start, zone)}`;
  const end = instant(endIso);
  if (!end) return `${begin} ${abbreviation}`;
  return `${begin} to ${clock(end, zone)} ${abbreviation}`;
}

export function parseBookingInstant(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(trimmed)) {
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  }
  const naive = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/.exec(trimmed);
  if (naive) {
    const zoned = melbourneDateTime(naive[1]!, `${naive[2]}:${naive[3]}`);
    const parsed = Date.parse(zoned);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString();
}
