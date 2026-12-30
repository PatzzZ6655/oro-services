import type { Business } from "@/lib/jobs-app/types";
import { melbourneOffset } from "@/lib/platform/calendar/zone";
import { calendarOAuthClient } from "@/lib/platform/calendar/write";
import { companyCalendars } from "@/lib/platform/calendar/read";
import {
  emptyConnectorResult,
  type CalendarDiff,
  type ConnectorFetchResult,
  type ConnectorWindow,
  type EvidenceConnectorAdapter,
  type KnownCalendarVisit,
} from "@/lib/platform/workbench/connectors/types";
import type { WorkbenchCalendarEvent, WorkbenchEvidenceEvent } from "@/lib/platform/workbench/types";

export type CalendarRawEvent = {
  id: string;
  status: string;
  summary: string;
  location: string;
  start: string;
  business: Business;
};

export type CalendarReadClient = {
  configured: boolean;
  listWindow(input: { windowStart: string; windowEnd: string; business: Business | "all" }): Promise<CalendarRawEvent[]>;
  /** Reserved for a later syncToken upgrade. Unused in this windowed MVP. */
  listSync?(syncToken: string): Promise<{ ok: true; syncToken: string; events: CalendarRawEvent[] } | { ok: false; status: number; error: string }>;
};

type TokenEnv = {
  GOOGLE_CALENDAR_CLIENT_ID?: string;
  GOOGLE_CALENDAR_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_CALENDAR_REFRESH_TOKEN?: string;
};

export function calendarCredentialsConfigured(env: NodeJS.ProcessEnv | TokenEnv = process.env): boolean {
  const { clientId, clientSecret } = calendarOAuthClient(env);
  const refreshToken = (env as TokenEnv).GOOGLE_CALENDAR_REFRESH_TOKEN?.trim() ?? "";
  return Boolean(clientId && clientSecret && refreshToken);
}

function whenOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { dateTime?: unknown; date?: unknown };
  if (typeof row.dateTime === "string") return row.dateTime;
  if (typeof row.date === "string") return `${row.date}T00:00:00${melbourneOffset(row.date)}`;
  return "";
}

async function accessToken(env: NodeJS.ProcessEnv | TokenEnv, fetchImpl: typeof fetch): Promise<string> {
  const { clientId, clientSecret } = calendarOAuthClient(env);
  const refreshToken = (env as TokenEnv).GOOGLE_CALENDAR_REFRESH_TOKEN?.trim() ?? "";
  if (!clientId || !clientSecret || !refreshToken) throw new Error("missing");
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Calendar token refresh failed.");
  const json = (await response.json()) as { access_token?: unknown };
  if (typeof json.access_token !== "string" || !json.access_token) throw new Error("Calendar token refresh failed.");
  return json.access_token;
}

async function listCalendarItems(
  fetchImpl: typeof fetch,
  token: string,
  calendarId: string,
  timeMin: string,
  timeMax: string,
): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  let page = "";
  for (let guard = 0; guard < 6; guard += 1) {
    const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`);
    url.searchParams.set("singleEvents", "true");
    url.searchParams.set("orderBy", "startTime");
    url.searchParams.set("timeMin", timeMin);
    url.searchParams.set("timeMax", timeMax);
    url.searchParams.set("maxResults", "250");
    url.searchParams.set("showDeleted", "true");
    if (page) url.searchParams.set("pageToken", page);
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error("Calendar window read failed.");
    const json = (await response.json()) as { items?: Record<string, unknown>[]; nextPageToken?: unknown };
    items.push(...(json.items ?? []));
    page = typeof json.nextPageToken === "string" ? json.nextPageToken : "";
    if (!page) break;
  }
  if(page)throw new Error("Calendar pagination incomplete; cursor unchanged.");
  return items;
}

/** Read-only Calendar window. GET only — never inserts, patches, or deletes events. */
export function createGoogleCalendarClient(input: {
  env?: NodeJS.ProcessEnv | TokenEnv;
  fetchImpl?: typeof fetch;
} = {}): CalendarReadClient {
  const env = input.env ?? process.env;
  const fetchImpl = input.fetchImpl ?? fetch;
  return {
    configured: calendarCredentialsConfigured(env),
    async listWindow(window) {
      const token = await accessToken(env, fetchImpl);
      const calendars: Array<{ key: "emoro" | "emporo"; business: Business }> = [
        { key: "emoro", business: "emoro" },
        { key: "emporo", business: "emporo" },
      ];
      const out: CalendarRawEvent[] = [];
      for (const calendar of calendars) {
        if (window.business !== "all" && window.business !== calendar.business) continue;
        const items = await listCalendarItems(fetchImpl, token, companyCalendars[calendar.key], window.windowStart, window.windowEnd);
        for (const item of items) {
          if (typeof item.id !== "string" || !item.id) continue;
          out.push({
            id: item.id,
            status: typeof item.status === "string" ? item.status : "unknown",
            summary: typeof item.summary === "string" ? item.summary : "",
            location: typeof item.location === "string" ? item.location : "",
            start: whenOf(item.start),
            business: calendar.business,
          });
        }
      }
      return out;
    },
  };
}

export function diffCalendarEvents(
  live: readonly CalendarRawEvent[],
  known: readonly KnownCalendarVisit[],
): CalendarDiff {
  const key=(b:Business,id:string)=>b+":"+id;
  const knownById = new Map(known.filter((row) => row.eventId.trim()).map((row) => [key(row.business,row.eventId), row]));
  const liveById = new Map(live.map((row) => [key(row.business,row.id), row]));
  const added: WorkbenchCalendarEvent[] = [];
  const rescheduled: Array<WorkbenchCalendarEvent & { previousStart: string }> = [];
  const cancelled: KnownCalendarVisit[] = [];

  for (const event of live) {
    const mapped: WorkbenchCalendarEvent = {
      eventId: event.id,
      business: event.business,
      address: event.location || undefined,
      start: event.start,
      summary: event.summary,
    };
    const previous = knownById.get(key(event.business,event.id));
    if (event.status === "cancelled") {
      cancelled.push(previous ?? { eventId: event.id, business: event.business, start: event.start, address: event.location });
      continue;
    }
    if (event.status!=="confirmed") continue;
    if (!previous) {
      added.push(mapped);
      continue;
    }
    if (previous.start && event.start && Date.parse(previous.start) !== Date.parse(event.start)) {
      rescheduled.push({ ...mapped, jobId: previous.jobId, previousStart: previous.start });
    }
  }

  // A missing event may be out of window, absent from an incremental response,
  // or on an unread page. It is never proof of cancellation.
  const unverified=known.filter(v=>v.eventId.trim()&&!liveById.has(key(v.business,v.eventId)));
  return { added, rescheduled, cancelled, unverified };
}

function calendarEvidence(diff: CalendarDiff, business: Business | "all"): WorkbenchEvidenceEvent[] {
  const rows: WorkbenchEvidenceEvent[] = [];
  for (const event of diff.added) {
    if (business !== "all" && event.business !== business) continue;
    rows.push({
      source: "calendar",
      externalId: event.eventId,
      threadId: "",
      business: event.business,
      address: event.address,
      summary: `Calendar visit added: ${event.summary || event.eventId}`,
      occurredAt: event.start,
    });
  }
  for (const event of diff.rescheduled) {
    if (business !== "all" && event.business !== business) continue;
    rows.push({
      source: "calendar",
      externalId: `${event.eventId}:rescheduled:${event.start}`,
      threadId: "",
      business: event.business,
      address: event.address,
      summary: `Calendar visit rescheduled: ${event.summary || event.eventId}`,
      occurredAt: event.start,
    });
  }
  for (const visit of diff.cancelled) {
    if (business !== "all" && visit.business !== business) continue;
    rows.push({
      source: "calendar",
      externalId: `${visit.eventId}:cancelled`,
      threadId: "",
      business: visit.business,
      address: visit.address,
      summary: `Calendar visit cancelled: ${visit.eventId}`,
      boundJobId:visit.jobId,calendarEventId:visit.eventId,calendarStatus:"cancelled",
      occurredAt: visit.start || new Date().toISOString(),
    });
  }
  return rows;
}

export function createCalendarAdapter(input: {
  business: Business | "all";
  client?: CalendarReadClient;
  knownVisits?: readonly KnownCalendarVisit[];
  env?: NodeJS.ProcessEnv;
}): EvidenceConnectorAdapter & { lastDiff: CalendarDiff | null } {
  const adapter: EvidenceConnectorAdapter & { lastDiff: CalendarDiff | null } = {
    source: "calendar",
    business: input.business,
    lastDiff: null,
    async fetchWindow(window: ConnectorWindow): Promise<ConnectorFetchResult> {
      const client = input.client ?? createGoogleCalendarClient({ env: input.env ?? process.env });
      if (!client.configured) {
        return emptyConnectorResult("calendar", input.business, window, {
          status: "unconfigured",
          error: "Google Calendar read credentials are not configured.",
          dataStale: true,
        });
      }
      try {
        let events: CalendarRawEvent[] = [];
        let nextCursorToken = window.cursorToken;
        let usedHistory = false;
        const syncToken = window.cursorToken.trim();
        if (syncToken && client.listSync) {
          const synced = await client.listSync(syncToken);
          if (synced.ok) {
            usedHistory = true;
            events = synced.events;
            nextCursorToken = synced.syncToken || syncToken;
          } else if (synced.status === 410 || synced.status === 404) {
            events = await client.listWindow({
              windowStart: window.windowStart,
              windowEnd: window.windowEnd,
              business: input.business,
            });
            nextCursorToken = "";
          } else {
            return emptyConnectorResult("calendar", input.business, window, {
              status: "error",
              error: synced.error || "Calendar sync read failed.",
              dataStale: true,
            });
          }
        } else {
          events = await client.listWindow({
            windowStart: window.windowStart,
            windowEnd: window.windowEnd,
            business: input.business,
          });
        }
        const known = (input.knownVisits ?? []).filter((visit) => input.business === "all" || visit.business === input.business);
        const diff = diffCalendarEvents(events, known);
        adapter.lastDiff = diff;
        const liveEvents: WorkbenchCalendarEvent[] = events
          .filter((event) => event.status === "confirmed" && (input.business === "all" || event.business === input.business))
          .map((event) => ({
            eventId: event.id,
            business: event.business,
            address: event.location || undefined,
            start: event.start,
            summary: event.summary,
            verification:"confirmed" as const,
          }));
        return {
          ok: true,
          source: "calendar",
          business: input.business,
          status: "live",
          evidence: calendarEvidence(diff, input.business),
          calendarEvents: liveEvents,
          seenIds: liveEvents.map((event) => event.eventId),
          nextCursorToken,
          windowStart: window.windowStart,
          windowEnd: window.windowEnd,
          error: "",
          dataStale: false,
          historyExpired: false,
          usedHistory,
          writesExternal: false,
        };
      } catch (caught) {
        const error = caught instanceof Error ? caught.message : "Calendar read failed.";
        return emptyConnectorResult("calendar", input.business, window, {
          status: "error",
          error,
          dataStale: true,
        });
      }
    },
  };
  return adapter;
}
