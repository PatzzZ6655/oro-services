import { siteUrl } from "@/lib/content";

export const oroRemindersCalendarId = "c_213caf4dabe9c1ee8fd6ff3f167e31cd1fea1cf3ff2689092a918ede40b64e19@group.calendar.google.com";
export const victoriaHolidaysCalendarId = "7a8e788si2j3qrc12lpq97jktr1q6oi9@import.calendar.google.com";
export const chinaHolidaysCalendarId = "en.china#holiday@group.v.calendar.google.com";

export const emoroCalendarId = "c_b4565175fe1c131942f0c08d05f4520023ca4a55886bf25f0a371754ba515ae0@group.calendar.google.com";
export const emporoCalendarId = "c_07c83fe3717a456f6c0bcc881ed4f4583d4ece64faadf992026db9c5df28c10d@group.calendar.google.com";

export type ReminderCalendarKey = "reminders" | "emoro" | "emporo";

export const reminderCalendarChoices: { key: ReminderCalendarKey; label: string; id: string }[] = [
  { key: "reminders", label: "ORO Reminders", id: oroRemindersCalendarId },
  { key: "emoro", label: "Emoro Building", id: emoroCalendarId },
  { key: "emporo", label: "Emporo Plumbing", id: emporoCalendarId },
];

export function reminderCalendarId(key: string): string {
  return reminderCalendarChoices.find((choice) => choice.key === key)?.id ?? "";
}

export function plusHour(time: string): string {
  const match = /^(\d{2}):(\d{2})$/.exec(time.trim());
  if (!match) return "10:00";
  const total = Number(match[1]) * 60 + Number(match[2]) + 60;
  const wrapped = ((total % (24 * 60)) + 24 * 60) % (24 * 60);
  return `${String(Math.floor(wrapped / 60)).padStart(2, "0")}:${String(wrapped % 60).padStart(2, "0")}`;
}

function nextDay(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

export function jobPageUrl(jobId: string, business: "emoro" | "emporo"): string {
  return `${siteUrl.replace(/\/$/, "")}/jobs/job/${encodeURIComponent(jobId)}?business=${business}`;
}

export function reminderDescription(input: { note: string; address: string; jobId: string; business: "emoro" | "emporo" | "" }): string {
  const note = input.note.replace(/\r/g, "").trim();
  const lines = [note];
  if (input.address.trim()) lines.push(`Address: ${input.address.trim()}`);
  if (input.jobId && (input.business === "emoro" || input.business === "emporo")) lines.push(`Job: ${jobPageUrl(input.jobId, input.business)}`);
  return lines.filter(Boolean).join("\n");
}

export function linkedJobFromDescription(description: string): { jobId: string; business: "emoro" | "emporo"; address: string; href: string; note: string } | null {
  const href = description.match(/Job: (https:\/\/www\.orosvc\.com\/jobs\/job\/[^\s]+)/)?.[1] ?? "";
  const parsed = href.match(/\/jobs\/job\/([^?]+)\?business=(emoro|emporo)/);
  if (!parsed) return null;
  const address = description.match(/^Address: (.+)$/m)?.[1]?.trim() ?? "";
  const note = description.split("\n").filter((line) => !line.startsWith("Address: ") && !line.startsWith("Job: ")).join("\n").trim();
  return { jobId: decodeURIComponent(parsed[1]!), business: parsed[2] as "emoro" | "emporo", address, href, note };
}

/** A private reminder. No guests and no reminder popups. */
export function ownReminderResource(input: { title: string; date: string; start: string; end: string; note: string; calendar: ReminderCalendarKey; address?: string; jobId?: string; business?: "emoro" | "emporo" | "" }): Record<string, unknown> | null {
  const title = input.title.replace(/\s+/g, " ").trim();
  const date = input.date.trim();
  const start = input.start.trim();
  const end = input.end.trim();
  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end)) return null;
  const endDate = end <= start ? nextDay(date) : date;
  return {
    summary: title.slice(0, 200),
    description: reminderDescription({ note: input.note, address: input.address ?? "", jobId: input.jobId ?? "", business: input.business ?? "" }),
    start: { dateTime: `${date}T${start}:00`, timeZone: "Australia/Melbourne" },
    end: { dateTime: `${endDate}T${end}:00`, timeZone: "Australia/Melbourne" },
    visibility: input.calendar === "reminders" ? "private" : "default",
    reminders: { useDefault: false },
    extendedProperties: { private: { oroOwn: "1" } },
  };
}

export function ownReminderUrl(calendarId: string, eventId = ""): string {
  const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
  const path = eventId ? `${base}/${encodeURIComponent(eventId)}` : base;
  return `${path}?sendUpdates=none`;
}

export type HolidaySource = "vic" | "china";
export type HolidayMark = { day: string; name: string; source: HolidaySource };

/** Inclusive start date, exclusive end date. Cancelled items are skipped. Tentative items stay. */
export function holidayMarks(items: readonly { summary?: string; status?: string; startDate?: string; endDate?: string }[], source: HolidaySource = "vic"): HolidayMark[] {
  const marks: HolidayMark[] = [];
  for (const item of items) {
    const name = (item.summary ?? "").trim();
    const start = (item.startDate ?? "").slice(0, 10);
    if (!name || item.status === "cancelled" || !/^\d{4}-\d{2}-\d{2}$/.test(start)) continue;
    const end = /^\d{4}-\d{2}-\d{2}$/.test((item.endDate ?? "").slice(0, 10)) ? item.endDate!.slice(0, 10) : nextDay(start);
    const stop = end > start ? end : nextDay(start);
    let day = start;
    for (let guard = 0; day < stop && guard < 14; guard += 1) {
      marks.push({ day, name, source });
      day = nextDay(day);
    }
  }
  return marks;
}

export function holidayItemsFromGoogle(items: readonly Record<string, unknown>[]): { summary: string; status: string; startDate: string; endDate: string }[] {
  return items.flatMap((item) => {
    const start = item.start && typeof item.start === "object" ? (item.start as { date?: unknown }).date : "";
    const end = item.end && typeof item.end === "object" ? (item.end as { date?: unknown }).date : "";
    return [{
      summary: typeof item.summary === "string" ? item.summary : "",
      status: typeof item.status === "string" ? item.status : "",
      startDate: typeof start === "string" ? start : "",
      endDate: typeof end === "string" ? end : "",
    }];
  });
}
