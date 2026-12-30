import "server-only";
import { calendarOAuthClient } from "@/lib/platform/calendar/write";
import {reminderCalendarId,ownReminderResource,ownReminderUrl,type ReminderCalendarKey} from "./own-event-shared";
export * from "./own-event-shared";

type TokenEnv = {
  GOOGLE_CALENDAR_CLIENT_ID?: string;
  GOOGLE_CALENDAR_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_CALENDAR_REFRESH_TOKEN?: string;
};

async function accessToken(env: NodeJS.ProcessEnv | TokenEnv, fetchImpl: typeof fetch): Promise<string> {
  const { clientId, clientSecret } = calendarOAuthClient(env);
  const refresh = env.GOOGLE_CALENDAR_REFRESH_TOKEN?.trim() ?? "";
  if (!clientId || !clientSecret || !refresh) throw new Error("missing");
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refresh, grant_type: "refresh_token" }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("token");
  const json = (await response.json()) as { access_token?: unknown };
  if (typeof json.access_token !== "string" || !json.access_token) throw new Error("token");
  return json.access_token;
}

export async function writeOwnReminder(input: {
  action: "save" | "move" | "delete";
  calendar: ReminderCalendarKey;
  eventId?: string;
  title?: string;
  date?: string;
  start?: string;
  end?: string;
  note?: string;
  address?: string;
  jobId?: string;
  business?: "emoro" | "emporo" | "";
  env?: TokenEnv;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true; eventId: string } | { ok: false; message: string }> {
  const calendarId = reminderCalendarId(input.calendar);
  const fetchImpl = input.fetchImpl ?? fetch;
  if (!calendarId) return { ok: false, message: "Choose a calendar." };
  try {
    const token = await accessToken(input.env ?? process.env, fetchImpl);
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/json", "content-type": "application/json" };
    if (input.action === "delete") {
      const eventId = input.eventId?.trim() ?? "";
      if (!eventId) return { ok: false, message: "That reminder could not be found." };
      const response = await fetchImpl(ownReminderUrl(calendarId, eventId), { method: "DELETE", headers, cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (!response.ok && response.status !== 404 && response.status !== 410) return { ok: false, message: "The reminder was not deleted." };
      return { ok: true, eventId };
    }
    const body = ownReminderResource({
      title: input.title ?? "",
      date: input.date ?? "",
      start: input.start ?? "",
      end: input.end ?? "",
      note: input.note ?? "",
      calendar: input.calendar,
      address: input.address,
      jobId: input.jobId,
      business: input.business,
    });
    if (!body) return { ok: false, message: "Add a title and a time." };
    const eventId = input.eventId?.trim() ?? "";
    const response = await fetchImpl(ownReminderUrl(calendarId, eventId), {
      method: eventId ? "PATCH" : "POST",
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return { ok: false, message: "The reminder was not saved." };
    const json = (await response.json().catch(() => null)) as { id?: unknown } | null;
    const id = typeof json?.id === "string" && json.id ? json.id : eventId;
    return id ? { ok: true, eventId: id } : { ok: false, message: "The reminder was not saved." };
  } catch {
    return { ok: false, message: "Google Calendar could not be reached." };
  }
}
