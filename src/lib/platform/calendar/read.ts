import { melbourneOffset } from "@/lib/platform/calendar/zone";
import { calendarOAuthClient } from "@/lib/platform/calendar/write";
import { holidayMarks, oroRemindersCalendarId, victoriaHolidaysCalendarId, type HolidayMark } from "@/lib/platform/calendar/own-event";

const tokenUrl = "https://oauth2.googleapis.com/token";

export const companyCalendars = {
  emoro: "c_b4565175fe1c131942f0c08d05f4520023ca4a55886bf25f0a371754ba515ae0@group.calendar.google.com",
  emporo: "c_07c83fe3717a456f6c0bcc881ed4f4583d4ece64faadf992026db9c5df28c10d@group.calendar.google.com",
  primary: "pat.z@orosvc.com",
  reminders: oroRemindersCalendarId,
} as const;

export type ReadEvent = {
  id: string;
  iCalUID: string;
  calendar: "primary" | "emoro" | "emporo" | "reminders";
  summary: string;
  location: string;
  description: string;
  own: boolean;
  startMs: number;
  endMs: number;
  allDay: boolean;
  organizerEmail: string;
  creatorEmail: string;
};

export type CalendarRead = { events: ReadEvent[]; holidays: HolidayMark[] };

type TokenEnv = {
  GOOGLE_CALENDAR_CLIENT_ID?: string;
  GOOGLE_CALENDAR_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_CALENDAR_REFRESH_TOKEN?: string;
};

async function accessToken(env: NodeJS.ProcessEnv | TokenEnv, fetchImpl: typeof fetch): Promise<string> {
  const { clientId, clientSecret } = calendarOAuthClient(env);
  const refreshToken = env.GOOGLE_CALENDAR_REFRESH_TOKEN?.trim() ?? "";
  if (!clientId || !clientSecret || !refreshToken) throw new Error("missing");
  const response = await fetchImpl(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("token");
  const json = (await response.json()) as { access_token?: unknown };
  if (typeof json.access_token !== "string" || !json.access_token) throw new Error("token");
  return json.access_token;
}

function emailOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const email = (value as { email?: unknown }).email;
  return typeof email === "string" ? email : "";
}

function whenOf(value: unknown): { ms: number; allDay: boolean } | null {
  if (!value || typeof value !== "object") return null;
  const row = value as { dateTime?: unknown; date?: unknown };
  if (typeof row.dateTime === "string") {
    const ms = Date.parse(row.dateTime);
    return Number.isFinite(ms) ? { ms, allDay: false } : null;
  }
  if (typeof row.date === "string") {
    const ms = Date.parse(`${row.date}T00:00:00${melbourneOffset(row.date)}`);
    return Number.isFinite(ms) ? { ms, allDay: true } : null;
  }
  return null;
}

function ownOf(item: Record<string, unknown>): boolean {
  const extended = item.extendedProperties;
  if (!extended || typeof extended !== "object") return false;
  const priv = (extended as { private?: unknown }).private;
  if (!priv || typeof priv !== "object") return false;
  return (priv as { oroOwn?: unknown }).oroOwn === "1";
}

async function listItems(fetchImpl: typeof fetch, token: string, calendarId: string, timeMin: string, timeMax: string): Promise<Record<string, unknown>[] | "fail"> {
  const items: Record<string, unknown>[] = [];
  let page = "";
  for (let guard = 0; guard < 6; guard += 1) {
    const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
    url.searchParams.set("singleEvents", "true");
    url.searchParams.set("orderBy", "startTime");
    url.searchParams.set("timeMin", timeMin);
    url.searchParams.set("timeMax", timeMax);
    url.searchParams.set("maxResults", "250");
    if (page) url.searchParams.set("pageToken", page);
    const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return "fail";
    const json = (await response.json()) as { items?: Record<string, unknown>[]; nextPageToken?: unknown };
    items.push(...(json.items ?? []));
    page = typeof json.nextPageToken === "string" ? json.nextPageToken : "";
    if (!page) break;
  }
  return items;
}

/** Company calendars and ORO Reminders. A missing reminders or holiday calendar does not hide the others. */
export async function readGoogleEvents(input: { timeMin: string; timeMax: string; env?: NodeJS.ProcessEnv | TokenEnv; fetchImpl?: typeof fetch }): Promise<CalendarRead | "unavailable"> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const env = input.env ?? process.env;
  let token = "";
  try {
    token = await accessToken(env, fetchImpl);
  } catch {
    return "unavailable";
  }
  const out: ReadEvent[] = [];
  for (const calendar of ["primary", "emoro", "emporo", "reminders"] as const) {
    const items = await listItems(fetchImpl, token, companyCalendars[calendar], input.timeMin, input.timeMax);
    if (items === "fail") {
      if (calendar === "reminders") continue;
      return "unavailable";
    }
    for (const item of items) {
      if (item.status === "cancelled") continue;
      const start = whenOf(item.start);
      const end = whenOf(item.end);
      if (!start || typeof item.id !== "string") continue;
      out.push({
        id: item.id,
        iCalUID: typeof item.iCalUID === "string" ? item.iCalUID : "",
        calendar,
        summary: typeof item.summary === "string" ? item.summary : "",
        location: typeof item.location === "string" ? item.location : "",
        description: typeof item.description === "string" ? item.description : "",
        own: ownOf(item),
        startMs: start.ms,
        endMs: end?.ms ?? start.ms + 60 * 60 * 1000,
        allDay: start.allDay,
        organizerEmail: emailOf(item.organizer),
        creatorEmail: emailOf(item.creator),
      });
    }
  }
  const holidayItems = await listItems(fetchImpl, token, victoriaHolidaysCalendarId, input.timeMin, input.timeMax);
  const holidays = holidayItems === "fail" ? [] : holidayMarks(holidayItems.flatMap((item) => {
    const start = item.start && typeof item.start === "object" ? (item.start as { date?: unknown }).date : "";
    const end = item.end && typeof item.end === "object" ? (item.end as { date?: unknown }).date : "";
    return [{
      summary: typeof item.summary === "string" ? item.summary : "",
      status: typeof item.status === "string" ? item.status : "",
      startDate: typeof start === "string" ? start : "",
      endDate: typeof end === "string" ? end : "",
    }];
  }));
  return { events: out, holidays };
}
