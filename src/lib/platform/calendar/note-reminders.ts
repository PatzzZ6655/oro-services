import { hideJobNote } from "@/lib/jobs-app/job-notes-store";
import { normaliseReminders, type NoteReminder } from "@/lib/jobs-app/note-reminders";

const tokenUrl = "https://oauth2.googleapis.com/token";

/** Shared job calendars. Private note reminders must never write these. */
const sharedJobCalendars = new Set([
  "c_b4565175fe1c131942f0c08d05f4520023ca4a55886bf25f0a371754ba515ae0@group.calendar.google.com",
  "c_07c83fe3717a456f6c0bcc881ed4f4583d4ece64faadf992026db9c5df28c10d@group.calendar.google.com",
]);

type ReminderEnv = {
  NOTE_REMINDERS_CALENDAR_ID?: string;
  GOOGLE_CALENDAR_CLIENT_ID?: string;
  GOOGLE_CALENDAR_CLIENT_SECRET?: string;
  GOOGLE_CALENDAR_REFRESH_TOKEN?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
};

export type ReminderSync = {
  reminders: NoteReminder[];
  calendar: "synced" | "skipped" | "failed";
  reason: string;
};

/** The secondary calendar id. Primary and the shared job calendars are refused. */
export function noteRemindersCalendarId(env: NodeJS.ProcessEnv | ReminderEnv = process.env): string {
  const id = (env as ReminderEnv).NOTE_REMINDERS_CALENDAR_ID?.trim() ?? "";
  if (!id || id.toLowerCase() === "primary" || sharedJobCalendars.has(id)) return "";
  return id;
}

export function nextCalendarDate(ymd: string): string {
  const [year, month, day] = ymd.split("-").map(Number);
  const utc = new Date(Date.UTC(year!, (month ?? 1) - 1, (day ?? 1) + 1));
  return utc.toISOString().slice(0, 10);
}

export function reminderEndDateTime(date: string, time: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const utc = new Date(Date.UTC(year!, (month ?? 1) - 1, day ?? 1, hour ?? 0, (minute ?? 0) + 30));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${utc.getUTCFullYear()}-${pad(utc.getUTCMonth() + 1)}-${pad(utc.getUTCDate())}T${pad(utc.getUTCHours())}:${pad(utc.getUTCMinutes())}:00`;
}

export function noteReminderLink(noteId: string, origin?: string): string {
  let base = "https://www.orosvc.com";
  if (origin) {
    try {
      const url = new URL(origin);
      if (url.host === "www.orosvc.com" || url.host === "orosvc.com") base = "https://www.orosvc.com";
      else if (url.protocol === "https:" && url.host.endsWith(".vercel.app") && url.host.startsWith("oro-services")) base = url.origin;
    } catch {
      base = "https://www.orosvc.com";
    }
  }
  return `${base}/jobs/note/list?note=${encodeURIComponent(noteId)}`;
}

/** A private event. No guests, popup only, Melbourne time. A blank time is all-day. */
export function privateReminderEvent(input: { title: string; date: string; time: string; address: string; jobId: string; noteUrl: string }): Record<string, unknown> {
  const address = input.address.replace(/\s+/g, " ").trim();
  const title = input.title.replace(/\s+/g, " ").trim() || "Note";
  const summary = (address ? `Reminder: ${title} – ${address}` : `Reminder: ${title}`).slice(0, 200);
  const description = [
    address ? `Address: ${address}` : "",
    input.jobId ? `Job ID: ${input.jobId}` : "",
    input.noteUrl ? `Note: ${input.noteUrl}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const allDay = !input.time;
  return {
    summary,
    description,
    start: allDay ? { date: input.date } : { dateTime: `${input.date}T${input.time}:00`, timeZone: "Australia/Melbourne" },
    end: allDay ? { date: nextCalendarDate(input.date) } : { dateTime: reminderEndDateTime(input.date, input.time), timeZone: "Australia/Melbourne" },
    visibility: "private",
    reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 10 }] },
  };
}

function reminderCredentials(env: NodeJS.ProcessEnv | ReminderEnv): { clientId: string; clientSecret: string; refreshToken: string } | null {
  const row = env as ReminderEnv;
  const clientId = row.GOOGLE_CALENDAR_CLIENT_ID?.trim() ?? "";
  const clientSecret = row.GOOGLE_CALENDAR_CLIENT_SECRET?.trim() ?? "";
  const refreshToken = row.GOOGLE_CALENDAR_REFRESH_TOKEN?.trim() ?? "";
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

function eventUrl(calendarId: string, eventId = ""): string {
  const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
  const path = eventId ? `${base}/${encodeURIComponent(eventId)}` : base;
  return `${path}?sendUpdates=none`;
}

function sameReminder(left: NoteReminder, right: NoteReminder): boolean {
  return left.title === right.title && left.date === right.date && left.time === right.time && left.eventId === right.eventId;
}

function withPreviousIds(previous: NoteReminder[], next: NoteReminder[]): NoteReminder[] {
  return next.map((reminder) => {
    if (reminder.eventId) return reminder;
    const stored = previous.find((item) => item.id === reminder.id);
    return stored?.eventId ? { ...reminder, eventId: stored.eventId } : reminder;
  });
}

/**
 * Create, update, or remove private events on NOTE_REMINDERS_CALENDAR_ID.
 * Uses the dedicated Calendar client only. Does not read CALENDAR_SYNC_ENABLED or PLATFORM_AUTOMATION_LIVE.
 */
export async function syncPrivateReminders(
  input: { previous: NoteReminder[]; next: NoteReminder[]; address: string; jobId: string; noteId: string; origin?: string },
  fetchImpl: typeof fetch = fetch,
  env: NodeJS.ProcessEnv | ReminderEnv = process.env,
): Promise<ReminderSync> {
  const reminders = withPreviousIds(input.previous, input.next);
  const calendarId = noteRemindersCalendarId(env);
  if (!calendarId) return { reminders, calendar: "skipped", reason: "NOTE_REMINDERS_CALENDAR_ID is not set." };
  const creds = reminderCredentials(env);
  if (!creds) return { reminders, calendar: "skipped", reason: "Calendar credentials are not set." };
  const removed = input.previous.filter((item) => item.eventId && !reminders.some((reminder) => reminder.id === item.id));
  const changed = reminders.filter((reminder) => {
    if (!reminder.eventId) return false;
    const stored = input.previous.find((item) => item.id === reminder.id);
    return !stored || !sameReminder(stored, reminder);
  });
  const created = reminders.filter((reminder) => !reminder.eventId);
  if (removed.length + changed.length + created.length === 0) return { reminders, calendar: "synced", reason: "unchanged" };
  const noteUrl = noteReminderLink(input.noteId, input.origin);
  try {
    const token = await accessToken(creds, fetchImpl);
    let failed = false;
    for (const reminder of removed) {
      const response = await fetchImpl(eventUrl(calendarId, reminder.eventId), {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok && response.status !== 404 && response.status !== 410) failed = true;
    }
    const written = reminders.slice();
    for (const reminder of [...changed, ...created]) {
      const patching = Boolean(reminder.eventId);
      const response = await fetchImpl(eventUrl(calendarId, reminder.eventId), {
        method: patching ? "PATCH" : "POST",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", Accept: "application/json" },
        body: JSON.stringify(privateReminderEvent({ ...reminder, address: input.address, jobId: input.jobId, noteUrl })),
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      const index = written.findIndex((item) => item.id === reminder.id);
      if (!response.ok) {
        failed = true;
        continue;
      }
      const json = (await response.json().catch(() => null)) as { id?: unknown } | null;
      const eventId = typeof json?.id === "string" && json.id ? json.id : reminder.eventId;
      if (index >= 0) written[index] = { ...written[index]!, eventId };
    }
    if (failed) {
      console.info("Private reminder calendar did not write every event.");
      return { reminders: written, calendar: "failed", reason: "Calendar did not write." };
    }
    return { reminders: written, calendar: "synced", reason: "synced" };
  } catch {
    console.info("Private reminder calendar did not write.");
    return { reminders, calendar: "failed", reason: "Calendar did not write." };
  }
}

/** Remove stored events. A missing calendar id does nothing. Failures are logged and do not throw. */
export async function deletePrivateReminderEvents(
  reminders: NoteReminder[],
  fetchImpl: typeof fetch = fetch,
  env: NodeJS.ProcessEnv | ReminderEnv = process.env,
): Promise<void> {
  const calendarId = noteRemindersCalendarId(env);
  const creds = reminderCredentials(env);
  const ids = reminders.map((reminder) => reminder.eventId).filter(Boolean);
  if (!calendarId || !creds || ids.length === 0) return;
  try {
    const token = await accessToken(creds, fetchImpl);
    for (const eventId of ids) {
      const response = await fetchImpl(eventUrl(calendarId, eventId), {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok && response.status !== 404 && response.status !== 410) console.info("Private reminder calendar did not remove an event.", response.status);
    }
  } catch {
    console.info("Private reminder calendar did not remove events.");
  }
}

/** Hide the note and remove its private calendar events. The Job Notes page stays in Notion. */
export async function hideNoteAndClearReminders(
  pageId: string,
  fetchImpl: typeof fetch = fetch,
  env: NodeJS.ProcessEnv | ReminderEnv = process.env,
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  return hideJobNote(pageId, fetchImpl, async (items) => {
    await deletePrivateReminderEvents(normaliseReminders(items.reminders, ""), fetchImpl, env);
  });
}
