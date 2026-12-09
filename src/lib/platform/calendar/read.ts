import { melbourneOffset } from "@/lib/platform/calendar/zone";
import { calendarOAuthClient } from "@/lib/platform/calendar/write";

const tokenUrl = "https://oauth2.googleapis.com/token";

export const companyCalendars = {
  emoro: "c_b4565175fe1c131942f0c08d05f4520023ca4a55886bf25f0a371754ba515ae0@group.calendar.google.com",
  emporo: "c_07c83fe3717a456f6c0bcc881ed4f4583d4ece64faadf992026db9c5df28c10d@group.calendar.google.com",
  primary: "pat.z@orosvc.com",
} as const;

export type ReadEvent = {
  id: string;
  iCalUID: string;
  calendar: "primary" | "emoro" | "emporo";
  summary: string;
  location: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  organizerEmail: string;
  creatorEmail: string;
};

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

/** Read-only. calendar.events can list these calendars. Nothing is written. */
export async function readGoogleEvents(input: { timeMin: string; timeMax: string; env?: NodeJS.ProcessEnv | TokenEnv; fetchImpl?: typeof fetch }): Promise<ReadEvent[] | "unavailable"> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const env = input.env ?? process.env;
  let token = "";
  try {
    token = await accessToken(env, fetchImpl);
  } catch {
    return "unavailable";
  }
  const out: ReadEvent[] = [];
  for (const calendar of ["primary", "emoro", "emporo"] as const) {
    let page = "";
    for (let guard = 0; guard < 6; guard += 1) {
      const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(companyCalendars[calendar])}/events`);
      url.searchParams.set("singleEvents", "true");
      url.searchParams.set("orderBy", "startTime");
      url.searchParams.set("timeMin", input.timeMin);
      url.searchParams.set("timeMax", input.timeMax);
      url.searchParams.set("maxResults", "250");
      if (page) url.searchParams.set("pageToken", page);
      const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (!response.ok) return "unavailable";
      const json = (await response.json()) as { items?: Record<string, unknown>[]; nextPageToken?: unknown };
      for (const item of json.items ?? []) {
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
          startMs: start.ms,
          endMs: end?.ms ?? start.ms + 60 * 60 * 1000,
          allDay: start.allDay,
          organizerEmail: emailOf(item.organizer),
          creatorEmail: emailOf(item.creator),
        });
      }
      page = typeof json.nextPageToken === "string" ? json.nextPageToken : "";
      if (!page) break;
    }
  }
  return out;
}
