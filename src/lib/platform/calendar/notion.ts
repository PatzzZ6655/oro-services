const notionVersion = "2025-09-03";

function rich(content: string): { rich_text: { type: "text"; text: { content: string } }[] } {
  const text = content.trim().slice(0, 1900);
  return { rich_text: text ? [{ type: "text", text: { content: text } }] : [] };
}

/** The Notion fields Make writes after it creates a calendar event. The same values can be written again. */
export function calendarNotionProperties(input: { eventId?: string; start?: string; end?: string; clear?: boolean }): Record<string, unknown> {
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
  if (input.start) {
    properties["Scheduled Date"] = {
      date: { start: input.start, ...(input.end ? { end: input.end } : {}), time_zone: "Australia/Melbourne" },
    };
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
  fetchImpl?: typeof fetch;
  token?: string;
}): Promise<boolean> {
  const secret = (input.token ?? process.env.NOTION_TOKEN ?? "").trim();
  const jobId = input.jobId.replace(/-/g, "").trim();
  if (!secret || !jobId) return false;
  if (!input.clear && !(input.eventId ?? "").trim()) return false;
  const response = await (input.fetchImpl ?? fetch)(`https://api.notion.com/v1/pages/${jobId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ properties: calendarNotionProperties(input) }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
}
