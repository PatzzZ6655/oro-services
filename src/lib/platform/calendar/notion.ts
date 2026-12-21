import { postTelegram } from "@/lib/job-status/chase";
import { notionDateProperty, sanitizeNotionDateProperties } from "@/lib/platform/notion-date";

const notionVersion = "2025-09-03";

export type CalendarNotionFailure = { jobId: string; address: string; eventId: string; reason: string };

/** Posts on the Jobs topic. Returns false when Telegram is not configured. */
export async function alertCalendarNotion(text: string, env: object = process.env, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const record = env as { TELEGRAM_BOT_TOKEN?: string; TELEGRAM_ALERT_CHAT_ID?: string };
  const token = record.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chatId = record.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
  if (!token || !chatId) return false;
  return postTelegram(token, "sendMessage", { chat_id: chatId, text, disable_web_page_preview: true }, fetchImpl);
}

export async function saveCalendarNotion(input: {
  jobId: string;
  address: string;
  eventId?: string;
  start?: string;
  end?: string;
  clear?: boolean;
  scheduleKey?: string;
  fetchImpl?: typeof fetch;
  token?: string;
  alert?: (text: string) => Promise<boolean>;
}): Promise<{ ok: boolean; failure?: CalendarNotionFailure }> {
  const reason = "Notion did not store the calendar event.";
  let ok = false;
  try {
    ok = await writeCalendarNotion(input);
  } catch {
    ok = false;
  }
  if (ok) return { ok: true };
  const failure: CalendarNotionFailure = { jobId: input.jobId, address: input.address, eventId: input.eventId ?? "", reason };
  console.info(`Notion did not store the calendar event for ${input.address || input.jobId}.`);
  const tell = input.alert ?? ((text: string) => alertCalendarNotion(text));
  await tell(`${reason} ${input.address || input.jobId}. The event id stays in the copy and will be tried again.`).catch(() => false);
  return { ok: false, failure };
}

function rich(content: string): { rich_text: { type: "text"; text: { content: string } }[] } {
  const text = content.trim().slice(0, 1900);
  return { rich_text: text ? [{ type: "text", text: { content: text } }] : [] };
}

/** The Notion fields Make writes after it creates a calendar event. The same values can be written again. */
export function calendarNotionProperties(input: { eventId?: string; start?: string; end?: string; clear?: boolean; scheduleKey?: string }): Record<string, unknown> {
  if (input.clear) {
    return {
      "Google Calendar Event ID": { rich_text: [] },
      "Scheduled Date": { date: null },
    };
  }
  const properties: Record<string, unknown> = {
    "Google Calendar Event ID": rich(input.eventId ?? ""),
    "Scheduled Email Send": { checkbox: true },
  };
  const key = input.scheduleKey?.trim().slice(0, 1900) ?? "";
  if (key) properties["Last Schedule Emailed"] = { rich_text: [{ type: "text", text: { content: key } }] };
  if (input.start) {
    properties["Scheduled Date"] = notionDateProperty({
      start: input.start,
      end: input.end,
      timeZone: "Australia/Melbourne",
    });
  }
  return properties;
}

/** Make's event description: the contact, a colon, the phone, an underscore, then the priority. */
export function makeCalendarDescription(name: string, phone: string, priority: string): string {
  return `${name.trim()}: ${phone.trim()}_${priority.trim()}`;
}

export async function writeCalendarNotion(input: {
  jobId: string;
  eventId?: string;
  start?: string;
  end?: string;
  clear?: boolean;
  scheduleKey?: string;
  fetchImpl?: typeof fetch;
  token?: string;
}): Promise<boolean> {
  const secret = (input.token ?? process.env.NOTION_TOKEN ?? "").trim();
  const jobId = input.jobId.replace(/-/g, "").trim();
  if (!jobId) return false;
  if (!input.clear && !(input.eventId ?? "").trim()) return false;
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  const { writeOwnedJobPatch } = await import("@/lib/platform/cutover/owned");
  const { neonOnlyOn } = await import("@/lib/platform/cutover/flags");
  if (neonOnlyOn() || await neonOwnsJobId(jobId)) {
    return writeOwnedJobPatch({
      jobId,
      properties: calendarNotionProperties(input),
      notionPatch: async () => false,
    });
  }
  if (!secret) return false;
  const response = await (input.fetchImpl ?? fetch)(`https://api.notion.com/v1/pages/${jobId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ properties: sanitizeNotionDateProperties(calendarNotionProperties(input)) }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
}
