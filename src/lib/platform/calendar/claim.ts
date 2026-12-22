import { shadowVisitPlan } from "@/lib/job-status/keys";
import { melbourneOffset } from "@/lib/platform/calendar/zone";
import type { Query } from "@/lib/jobs/queries";
import { calendarSyncRealJobs, isTestJob } from "@/lib/platform/test-job";

function calendarLive(env: object): boolean {
  return (env as { CALENDAR_SYNC_ENABLED?: string }).CALENDAR_SYNC_ENABLED === "1";
}

function storedGoogleId(value: string): string {
  const id = value.trim();
  if (!id || id.startsWith("shadow-")) return "";
  return id;
}

const claimWindowMs = 15 * 60 * 1000;

const streetWords: Record<string, string> = {
  street: "st",
  st: "st",
  road: "rd",
  rd: "rd",
  avenue: "ave",
  ave: "ave",
  drive: "dr",
  dr: "dr",
  court: "ct",
  ct: "ct",
  place: "pl",
  pl: "pl",
  parade: "pde",
  crescent: "cres",
  lane: "ln",
  ln: "ln",
};

export function normaliseAddress(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((word) => word && word !== "vic" && word !== "victoria" && word !== "australia" && !/^\d{4}$/.test(word))
    .map((word) => streetWords[word] ?? word)
    .join(" ");
}

/** True when two addresses are the same after normalisation, or one is the leading part of the other. */
export function addressesMatch(left: string, right: string): boolean {
  const a = normaliseAddress(left);
  const b = normaliseAddress(right);
  if (!a || !b) return false;
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return longer.startsWith(`${shorter} `);
}

export function addCalendarDays(ymd: string, days: number): string {
  const [year, month, day] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(year || 1970, (month || 1) - 1, (day || 1) + days));
  return date.toISOString().slice(0, 10);
}

export function melbourneDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Today through 14 days ahead, in Melbourne. */
export function visitInWindow(date: string, today: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= today && date <= addCalendarDays(today, 14);
}

export type ListedEvent = {
  id: string;
  status: string;
  location: string;
  summary: string;
  startMs: number | null;
  allDay: boolean;
  date: string;
};

type GoogleEvent = {
  id?: unknown;
  status?: unknown;
  summary?: unknown;
  location?: unknown;
  start?: { dateTime?: unknown; date?: unknown };
};

export function listedEvent(raw: GoogleEvent): ListedEvent | null {
  const id = typeof raw.id === "string" ? raw.id : "";
  if (!id) return null;
  const dateTime = typeof raw.start?.dateTime === "string" ? raw.start.dateTime : "";
  const date = typeof raw.start?.date === "string" ? raw.start.date : dateTime.slice(0, 10);
  const startMs = dateTime ? Date.parse(dateTime) : Number.NaN;
  return {
    id,
    status: typeof raw.status === "string" ? raw.status : "",
    location: typeof raw.location === "string" ? raw.location : "",
    summary: typeof raw.summary === "string" ? raw.summary : "",
    startMs: Number.isFinite(startMs) ? startMs : null,
    allDay: !dateTime && Boolean(date),
    date,
  };
}

export function eventMatchesVisit(event: ListedEvent, address: string, start: string, allDay: boolean): boolean {
  if (event.status === "cancelled" || !event.id) return false;
  const samePlace = addressesMatch(event.location, address) || addressesMatch(event.summary, address);
  if (!samePlace) return false;
  if (allDay) return event.allDay && event.date === start.slice(0, 10);
  const want = Date.parse(start);
  if (!Number.isFinite(want) || event.startMs === null) return false;
  return Math.abs(event.startMs - want) <= claimWindowMs;
}

/** The closest start wins. A second event is never created when one already matches. */
export function pickClaim(events: ListedEvent[], address: string, start: string, allDay: boolean, excludeEventIds: readonly string[] = []): ListedEvent | null {
  const blocked = new Set(excludeEventIds.map((id) => id.trim()).filter(Boolean));
  const matches = events.filter((event) => !blocked.has(event.id) && eventMatchesVisit(event, address, start, allDay));
  if (matches.length === 0) return null;
  const want = Date.parse(start);
  if (allDay || !Number.isFinite(want)) return matches[0] ?? null;
  return matches.slice().sort((left, right) => Math.abs((left.startMs ?? want) - want) - Math.abs((right.startMs ?? want) - want))[0] ?? null;
}

export function claimSearchWindow(start: string, allDay: boolean): { timeMin: string; timeMax: string } | null {
  if (allDay) {
    const date = start.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const next = addCalendarDays(date, 1);
    return { timeMin: `${date}T00:00:00${melbourneOffset(date)}`, timeMax: `${next}T00:00:00${melbourneOffset(next)}` };
  }
  const ms = Date.parse(start);
  if (!Number.isFinite(ms)) return null;
  return { timeMin: new Date(ms - 16 * 60 * 1000).toISOString(), timeMax: new Date(ms + 16 * 60 * 1000).toISOString() };
}

function eventUrl(calendarId: string, eventId = ""): string {
  const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
  return eventId ? `${base}/${encodeURIComponent(eventId)}` : base;
}

export function calendarListUrl(calendarId: string, timeMin: string, timeMax: string): string {
  const params = new URLSearchParams({ singleEvents: "true", orderBy: "startTime", timeMin, timeMax, maxResults: "50" });
  return `${eventUrl(calendarId)}?${params.toString()}`;
}

async function googleGet(url: string, token: string, fetchImpl: typeof fetch): Promise<Response> {
  return fetchImpl(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
}

export async function readStoredEvent(calendarId: string, eventId: string, token: string, fetchImpl: typeof fetch): Promise<"ok" | "cancelled" | "missing" | "error"> {
  const response = await googleGet(eventUrl(calendarId, eventId), token, fetchImpl);
  if (response.status === 404 || response.status === 410) return "missing";
  if (!response.ok) return "error";
  const json = (await response.json().catch(() => null)) as { status?: unknown } | null;
  return json?.status === "cancelled" ? "cancelled" : "ok";
}

export async function listClaimEvents(calendarId: string, start: string, allDay: boolean, token: string, fetchImpl: typeof fetch): Promise<ListedEvent[] | "error"> {
  const window = claimSearchWindow(start, allDay);
  if (!window) return [];
  const response = await googleGet(calendarListUrl(calendarId, window.timeMin, window.timeMax), token, fetchImpl);
  if (!response.ok) return "error";
  const json = (await response.json().catch(() => null)) as { items?: GoogleEvent[] } | null;
  return (json?.items ?? []).flatMap((item) => {
    const event = listedEvent(item);
    return event ? [event] : [];
  });
}

/**
 * A stored id is updated when the event is still on the calendar.
 * A cancelled or missing id is not recreated until a search finds nothing else for this visit.
 */
export async function resolveClaim(input: {
  calendarId: string;
  eventId: string;
  address: string;
  start: string;
  allDay: boolean;
  token: string;
  fetchImpl: typeof fetch;
  excludeEventIds?: readonly string[];
}): Promise<{ eventId: string; claimed: boolean; title: string } | "error"> {
  const blocked = new Set((input.excludeEventIds ?? []).map((id) => storedGoogleId(id)).filter(Boolean));
  let eventId = storedGoogleId(input.eventId);
  if (eventId && blocked.has(eventId)) eventId = "";
  if (eventId) {
    const state = await readStoredEvent(input.calendarId, eventId, input.token, input.fetchImpl);
    if (state === "error") return "error";
    if (state === "ok") return { eventId, claimed: false, title: "" };
    console.info("Calendar event is cancelled or missing. Looking for an existing event.");
    eventId = "";
  }
  const listed = await listClaimEvents(input.calendarId, input.start, input.allDay, input.token, input.fetchImpl);
  if (listed === "error") return "error";
  const found = pickClaim(listed, input.address, input.start, input.allDay, [...blocked]);
  if (!found) return { eventId: "", claimed: false, title: "" };
  return { eventId: found.id, claimed: true, title: found.summary };
}

export type CalendarPreview = {
  jobId: string;
  visitId: string;
  business: string;
  address: string;
  start: string;
  decision: "would_update" | "would_claim" | "would_create" | "skipped";
  eventId: string;
  reason: string;
};

type PreviewRow = {
  visit_id: string;
  job_id: string;
  visit_date: string | null;
  visit_time: string | null;
  event_id: string | null;
  position: number | string | null;
  business: string | null;
  address: string | null;
  google_calendar_event_id: string | null;
  phones: string | null;
};

const previewSql = `SELECT v.id AS visit_id, v.job_id, v.visit_date, v.visit_time, v.event_id, v.position,
      j.business, j.address, j.google_calendar_event_id,
      COALESCE((SELECT string_agg(COALESCE(t.phone, ''), ',') FROM platform.job_tenants t WHERE t.job_id = v.job_id), '') AS phones
    FROM platform.job_visits v
    JOIN platform.jobs j ON j.notion_id = v.job_id
    WHERE v.visit_date >= $1 AND v.visit_date <= $2
    UNION ALL
    SELECT 'scheduled:' || j.notion_id, j.notion_id, substring(j.scheduled_at from 1 for 10),
      CASE WHEN j.scheduled_at ~ '[0-9]{2}:[0-9]{2}' THEN substring(j.scheduled_at from 12 for 5) ELSE '' END,
      COALESCE(j.google_calendar_event_id, ''), 1, j.business, j.address, j.google_calendar_event_id,
      COALESCE((SELECT string_agg(COALESCE(t.phone, ''), ',') FROM platform.job_tenants t WHERE t.job_id = j.notion_id), '')
    FROM platform.jobs j
    WHERE substring(j.scheduled_at from 1 for 10) >= $1 AND substring(j.scheduled_at from 1 for 10) <= $2
      AND NOT EXISTS (SELECT 1 FROM platform.job_visits v WHERE v.job_id = j.notion_id AND v.visit_date <> '')`;

function storedEventId(row: PreviewRow): string {
  const visit = storedGoogleId(row.event_id ?? "");
  if (visit) return visit;
  const first = String(row.position ?? "") === "1" || row.visit_id.startsWith("scheduled:");
  return first ? storedGoogleId(row.google_calendar_event_id ?? "") : "";
}

type CalendarEnv = {
  GOOGLE_CALENDAR_CLIENT_ID?: string;
  GOOGLE_CALENDAR_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_CALENDAR_REFRESH_TOKEN?: string;
  CALENDAR_SYNC_ENABLED?: string;
  CALENDAR_SYNC_REAL_JOBS?: string;
  PLATFORM_TEST_ONLY_JOBS?: string;
};

/** Reads the work calendar and does not insert, patch, or delete. */
export async function previewCalendarSync(input: {
  query: Query;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv | CalendarEnv;
  now?: Date;
  token?: string;
}): Promise<{ live: boolean; written: false; visits: CalendarPreview[] }> {
  const env = input.env ?? process.env;
  const today = melbourneDate(input.now ?? new Date());
  const end = addCalendarDays(today, 14);
  const rows = await input.query<PreviewRow>(previewSql, [today, end]);
  const live = calendarLive(env) && calendarSyncRealJobs(env);
  const visits: CalendarPreview[] = [];
  for (const row of rows) {
    const date = (row.visit_date ?? "").slice(0, 10);
    const business = row.business === "emporo" ? "emporo" : row.business === "emoro" ? "emoro" : "";
    const address = row.address?.trim() ?? "";
    const time = (row.visit_time ?? "").trim();
    const base = { jobId: row.job_id, visitId: row.visit_id, business, address, start: time ? `${date}T${time}` : date, eventId: "" };
    if (!visitInWindow(date, today)) continue;
    if (isTestJob(row.phones ?? "")) {
      visits.push({ ...base, decision: "skipped", reason: "test job" });
      continue;
    }
    if (!business || !address) {
      visits.push({ ...base, decision: "skipped", reason: "missing job" });
      continue;
    }
    const stored = storedEventId(row);
    const plan = shadowVisitPlan({ id: row.job_id, business, address, date, time, eventId: stored });
    const allDay = plan.allDay;
    const start = plan.payload.start ?? "";
    const calendarId = plan.payload.calendar ?? "";
    if (!input.token || !calendarId) {
      visits.push({
        ...base,
        start,
        decision: stored ? "would_update" : "would_create",
        eventId: stored,
        reason: input.token ? "missing calendar" : "not checked against Google",
      });
      continue;
    }
    if (stored) {
      const state = await readStoredEvent(calendarId, stored, input.token, input.fetchImpl ?? fetch);
      if (state === "error") {
        visits.push({ ...base, start, decision: "skipped", eventId: stored, reason: "calendar could not be read" });
        continue;
      }
      if (state === "ok") {
        visits.push({ ...base, start, decision: "would_update", eventId: stored, reason: "stored event" });
        continue;
      }
    }
    const listed = await listClaimEvents(calendarId, start, allDay, input.token, input.fetchImpl ?? fetch);
    if (listed === "error") {
      visits.push({ ...base, start, decision: "skipped", eventId: stored, reason: "calendar could not be read" });
      continue;
    }
    const siblingEvents = rows
      .filter((other) => other.job_id === row.job_id && other.visit_id !== row.visit_id)
      .map((other) => storedEventId(other))
      .filter(Boolean);
    const found = pickClaim(listed, address, start, allDay, siblingEvents);
    if (found) {
      visits.push({ ...base, start, decision: "would_claim", eventId: found.id, reason: stored ? "stored event is cancelled or missing" : "matching event" });
      continue;
    }
    visits.push({ ...base, start, decision: "would_create", eventId: "", reason: stored ? "stored event is cancelled or missing" : "no matching event" });
  }
  return { live, written: false, visits };
}
