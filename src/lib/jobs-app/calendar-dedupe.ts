import { addressesMatch, normaliseAddress } from "@/lib/platform/calendar/claim";

const halfHour = 30 * 60 * 1000;

export type CalendarCompany = "emoro" | "emporo" | "personal";

export type VisitMatch = {
  id: string;
  eventId: string;
  iCalUID: string;
  startMs: number;
  address: string;
  allDay: boolean;
  company?: "emoro" | "emporo";
};

export type GoogleMatch = {
  id: string;
  iCalUID: string;
  calendar: "primary" | "emoro" | "emporo" | "reminders";
  summary: string;
  location: string;
  description?: string;
  own?: boolean;
  startMs: number;
  endMs: number;
  allDay: boolean;
  organizerEmail: string;
  creatorEmail: string;
};

export function streetKey(value: string): string {
  const words = normaliseAddress(value).split(" ").filter(Boolean);
  const number = words.findIndex((word) => /^\d+[a-z]?$/.test(word));
  if (number < 0 || number + 1 >= words.length) return "";
  return `${words[number]} ${words[number + 1]}`;
}

export function makeScheduleAddress(summary: string): string {
  return summary.replace(/_Schedule (?:Created|Updated)\s*$/i, "").trim();
}

export function isMakeSchedule(event: GoogleMatch): boolean {
  return (event.calendar === "emoro" || event.calendar === "emporo") && /_Schedule (?:Created|Updated)\s*$/i.test(event.summary.trim());
}

export function isBricksInvite(event: GoogleMatch): boolean {
  return event.calendar === "primary"
    && event.creatorEmail.trim().toLowerCase() === "reply@bricksandagent.com"
    && event.organizerEmail.trim().toLowerCase() === "info.emoro@orosvc.com";
}

function near(left: number, right: number): boolean {
  return Math.abs(left - right) <= halfHour;
}

export function scheduleAddress(summary: string): string {
  return summary.replace(/_Schedule\b.*$/i, "").trim();
}

/** True when this Google event is the calendar copy of a platform visit. */
export function isPlatformCopy(event: GoogleMatch, visits: readonly VisitMatch[]): boolean {
  const ids = new Set<string>();
  for (const visit of visits) {
    if (visit.eventId.trim()) ids.add(visit.eventId.trim());
    if (visit.iCalUID.trim()) ids.add(visit.iCalUID.trim());
  }
  if ((event.id.trim() && ids.has(event.id.trim())) || (event.iCalUID.trim() && ids.has(event.iCalUID.trim()))) return true;
  if (event.calendar !== "emoro" && event.calendar !== "emporo") return false;
  if (event.allDay) return false;
  const raw = event.summary.trim();
  const place = scheduleAddress(raw);
  if (!place || place === raw) return false;
  return visits.some((visit) => {
    if (visit.allDay || !visit.company || visit.company !== event.calendar) return false;
    if (!near(event.startMs, visit.startMs)) return false;
    return addressesMatch(place, visit.address);
  });
}

function samePlace(left: string, right: string): boolean {
  const a = streetKey(left);
  const b = streetKey(right);
  return Boolean(a) && a === b;
}

function matchesVisit(event: GoogleMatch, visit: VisitMatch, place: string): boolean {
  if (!samePlace(place, visit.address)) return false;
  if (event.allDay || visit.allDay) {
    const day = 24 * 60 * 60 * 1000;
    return Math.abs(event.startMs - visit.startMs) < day;
  }
  return near(event.startMs, visit.startMs);
}

/** Drop Google copies of a platform visit, then keep one unmatched copy and prefer an address. */
export function dedupeCalendar(visits: readonly VisitMatch[], events: readonly GoogleMatch[]): GoogleMatch[] {
  const linked = new Set<string>();
  for (const visit of visits) {
    if (visit.eventId.trim()) linked.add(visit.eventId.trim());
    if (visit.iCalUID.trim()) linked.add(visit.iCalUID.trim());
  }
  const hidden = new Set<string>();
  for (const event of events) {
    if ((event.id && linked.has(event.id)) || (event.iCalUID && linked.has(event.iCalUID))) hidden.add(event.id);
  }
  for (const event of events) {
    if (hidden.has(event.id)) continue;
    const place = isMakeSchedule(event) ? makeScheduleAddress(event.summary) : isBricksInvite(event) ? event.location : "";
    if (!place) continue;
    if (visits.some((visit) => matchesVisit(event, visit, place))) hidden.add(event.id);
  }
  const open = events.filter((event) => !hidden.has(event.id));
  const used = new Set<string>();
  const kept: GoogleMatch[] = [];
  for (const event of open) {
    if (used.has(event.id)) continue;
    const twins = open.filter((other) => !used.has(other.id) && sameCopy(event, other));
    twins.forEach((twin) => used.add(twin.id));
    const withAddress = twins.find((twin) => twin.location.trim());
    kept.push(withAddress ?? twins[0] ?? event);
  }
  return kept;
}

function sameCopy(left: GoogleMatch, right: GoogleMatch): boolean {
  if (left.id === right.id) return true;
  if (left.iCalUID && left.iCalUID === right.iCalUID) return true;
  if (!(isMakeSchedule(left) || isBricksInvite(left)) || !(isMakeSchedule(right) || isBricksInvite(right))) return false;
  const leftPlace = isMakeSchedule(left) ? makeScheduleAddress(left.summary) : left.location;
  const rightPlace = isMakeSchedule(right) ? makeScheduleAddress(right.summary) : right.location;
  return samePlace(leftPlace, rightPlace) && near(left.startMs, right.startMs);
}

export function googleTone(event: GoogleMatch, visits: readonly VisitMatch[]): CalendarCompany {
  if (event.calendar === "emoro") return "emoro";
  if (event.calendar === "emporo") return "emporo";
  const place = isBricksInvite(event) ? event.location : "";
  if (place && visits.some((visit) => matchesVisit(event, visit, place))) return "emoro";
  return "personal";
}
