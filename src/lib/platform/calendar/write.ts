import type { Query } from "@/lib/jobs/queries";
import {workflowFenceInstalled,legacyWorkflowHeld,assertLegacyWorkflowEvent,type LegacyWorkflowScope} from "@/lib/platform/workflow/legacy-fence";
import { openN2Runtime,assertN2CalendarEvent } from "@/lib/platform/cutover/n2-runtime";
import { resolveClaim } from "@/lib/platform/calendar/claim";
import { realSwitchOn } from "@/lib/platform/real-switch";
import { calendarSyncRealJobs, logSkippedNotTest, passesTestJobGate, skippedNotTest } from "@/lib/platform/test-job";

export const calendarEventsScope = "https://www.googleapis.com/auth/calendar.events";

const tokenUrl = "https://oauth2.googleapis.com/token";

export type CalendarWrite = {
  action: "insert" | "patch" | "delete" | "skipped" | "failed";
  created: boolean;
  eventId: string;
  reason: string;
};

export function calendarSyncEnabled(env: NodeJS.ProcessEnv | { CALENDAR_SYNC_ENABLED?: string } = process.env): boolean {
  return (env as { CALENDAR_SYNC_ENABLED?: string }).CALENDAR_SYNC_ENABLED === "1";
}

/** A local placeholder is not a Google event id. */
export function realCalendarEventId(value: string): string {
  const id = value.trim();
  if (!id || id.startsWith("shadow-")) return "";
  return id;
}

export function googleEventResource(payload: Record<string, string>): Record<string, unknown> {
  const allDay = payload.allDay === "true";
  const minutes = Number(payload.reminderMinutes || "60");
  const depart = Number(payload.departMinutes || "");
  const overrides = [{ method: payload.reminderMethod || "popup", minutes: Number.isFinite(minutes) ? minutes : 60 }];
  if (Number.isFinite(depart) && depart > 0 && !overrides.some((item) => item.minutes === depart)) {
    overrides.push({ method: "popup", minutes: depart });
  }
  const resource: Record<string, unknown> = {
    summary: payload.summary,
    location: payload.location,
    start: allDay ? { date: payload.start } : { dateTime: payload.start, timeZone: "Australia/Melbourne" },
    end: allDay ? { date: payload.end } : { dateTime: payload.end, timeZone: "Australia/Melbourne" },
    reminders: { useDefault: false, overrides },
  };
  if (payload.keepStyle !== "1") {
    resource.description = payload.description;
    resource.colorId = payload.colorId;
  }
  return resource;
}

type CalendarEnv = {
  GOOGLE_CALENDAR_CLIENT_ID?: string;
  GOOGLE_CALENDAR_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_CALENDAR_REFRESH_TOKEN?: string;
};

/** Prefer a dedicated Calendar client. Fall back to the staff login client only when those are unset. */
export function calendarOAuthClient(env: NodeJS.ProcessEnv | CalendarEnv = process.env): { clientId: string; clientSecret: string } {
  const row = env as CalendarEnv;
  return {
    clientId: row.GOOGLE_CALENDAR_CLIENT_ID?.trim() || row.GOOGLE_CLIENT_ID?.trim() || "",
    clientSecret: row.GOOGLE_CALENDAR_CLIENT_SECRET?.trim() || row.GOOGLE_CLIENT_SECRET?.trim() || "",
  };
}

function credentials(env: NodeJS.ProcessEnv | CalendarEnv): { clientId: string; clientSecret: string; refreshToken: string } | null {
  const { clientId, clientSecret } = calendarOAuthClient(env);
  const refreshToken = (env as CalendarEnv).GOOGLE_CALENDAR_REFRESH_TOKEN?.trim() ?? "";
  if (!clientId || !clientSecret || !refreshToken) return null;
  return { clientId, clientSecret, refreshToken };
}

async function accessToken(creds: { clientId: string; clientSecret: string; refreshToken: string }, fetchImpl: typeof fetch): Promise<string> {
  const body = new URLSearchParams({
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    refresh_token: creds.refreshToken,
    grant_type: "refresh_token",
  });
  const response = await fetchImpl(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("calendar token");
  const json = (await response.json()) as { access_token?: unknown };
  if (typeof json.access_token !== "string" || !json.access_token) throw new Error("calendar token");
  return json.access_token;
}

/** Inserts a new event or patches the stored id. Off unless CALENDAR_SYNC_ENABLED=1. Does not read PLATFORM_AUTOMATION_LIVE. */
export async function applyCalendarPlan(payload: Record<string, string> | undefined, fetchImpl: typeof fetch = fetch, env: NodeJS.ProcessEnv | (CalendarEnv & { CALENDAR_SYNC_ENABLED?: string; CALENDAR_SYNC_REAL_JOBS?: string; PLATFORM_AUTOMATION_LIVE?: string; PLATFORM_TEST_ONLY_JOBS?: string }) = process.env, guardQuery?:Query,scope?:LegacyWorkflowScope): Promise<CalendarWrite> {
  const eventId = realCalendarEventId(payload?.event ?? "");
  if (!calendarSyncEnabled(env)) return { action: "skipped", created: false, eventId, reason: "Calendar sync is off." };
  const realJobs = calendarSyncRealJobs(env) || realSwitchOn(env, "calendar");
  if (!passesTestJobGate(payload?.phone ?? "", env) && !realJobs) {
    logSkippedNotTest();
    return { action: "skipped", created: false, eventId, reason: skippedNotTest };
  }
  const creds = credentials(env);
  if (!payload?.calendar || !creds) {
    console.info("Calendar sync skipped: calendar credentials are not set.");
    return { action: "skipped", created: false, eventId, reason: "Calendar credentials are not set." };
  }
  try {
    const fenceEnv=env as Record<string,string|undefined>;
    const required=fenceEnv.PLATFORM_WORKFLOW_RUNTIME_ENABLED==="1"||fenceEnv.PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED==="1";
    if(required&&!guardQuery)throw Error("Legacy calendar authority query required.");
    const fenced=guardQuery?await workflowFenceInstalled(guardQuery,fenceEnv):false;
    if(fenced&&(!scope||await legacyWorkflowHeld(guardQuery!,scope.jobId,scope.business)))throw Error("Legacy calendar job held.");
    if(fenced)await assertLegacyWorkflowEvent(guardQuery!,eventId);
    const n2=await openN2Runtime(guardQuery,env);
    if(n2)await assertN2CalendarEvent(n2,eventId);
    const token = await accessToken(creds, fetchImpl);
    const calendar = encodeURIComponent(payload.calendar);
    if (payload.action === "delete") {
      if (!eventId) return { action: "skipped", created: false, eventId: "", reason: "No event to delete." };
      if(fenced){if(!scope||await legacyWorkflowHeld(guardQuery!,scope.jobId,scope.business))throw Error("Legacy calendar job held.");await assertLegacyWorkflowEvent(guardQuery!,eventId);}
      const response = await fetchImpl(`https://www.googleapis.com/calendar/v3/calendars/${calendar}/events/${encodeURIComponent(eventId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok && response.status !== 404) {
        console.info("Calendar sync did not write.", response.status);
        return { action: "failed", created: false, eventId, reason: "Calendar did not write." };
      }
      return { action: "delete", created: false, eventId: "", reason: "deleted" };
    }
    let target = eventId;
    let claimed = false;
    const excludeEventIds = (payload.excludeEvents ?? "").split(",").map((id) => id.trim()).filter(Boolean);
    if (realJobs || payload.claim === "1") {
      const resolved = await resolveClaim({
        calendarId: payload.calendar,
        eventId: target,
        address: payload.location || payload.summary || "",
        start: payload.start ?? "",
        allDay: payload.allDay === "true",
        token,
        fetchImpl,
        excludeEventIds,
      });
      if (resolved === "error") {
        console.info("Calendar sync did not write.");
        return { action: "failed", created: false, eventId: target, reason: "Calendar did not write." };
      }
      target = resolved.eventId;
      claimed = resolved.claimed;
    }
    if(n2)await assertN2CalendarEvent(n2,target);
    if(fenced){if(!scope||await legacyWorkflowHeld(guardQuery!,scope.jobId,scope.business))throw Error("Legacy calendar job held.");await assertLegacyWorkflowEvent(guardQuery!,target);}
    const patching = Boolean(target);
    const url = patching
      ? `https://www.googleapis.com/calendar/v3/calendars/${calendar}/events/${encodeURIComponent(target)}`
      : `https://www.googleapis.com/calendar/v3/calendars/${calendar}/events`;
    const response = await fetchImpl(url, {
      method: patching ? "PATCH" : "POST",
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", Accept: "application/json" },
      body: JSON.stringify(googleEventResource(payload)),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      console.info("Calendar sync did not write.", response.status);
      return { action: "failed", created: false, eventId: target, reason: "Calendar did not write." };
    }
    const json = (await response.json()) as { id?: unknown };
    const id = typeof json.id === "string" && json.id ? json.id : target;
    return { action: patching ? "patch" : "insert", created: !patching, eventId: id, reason: patching ? (claimed ? "claimed" : "patched") : "inserted" };
  } catch {
    console.info("Calendar sync did not write.");
    return { action: "failed", created: false, eventId, reason: "Calendar did not write." };
  }
}
