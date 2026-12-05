/** A private date reminder stored on a note. The calendar event id is not shown in the UI. */
export type NoteReminder = {
  id: string;
  title: string;
  date: string;
  time: string;
  eventId: string;
};

export const noteReminderLimit = 6;

export function noteReminderId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function reminderFallbackTitle(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return (line || "Note").slice(0, 80);
}

export function cleanReminderDate(value: unknown): string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

export function cleanReminderTime(value: unknown): string {
  if (typeof value !== "string") return "";
  const match = value.trim().match(/^(\d{2}):(\d{2})(?::\d{2})?$/);
  if (!match) return "";
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return "";
  return `${match[1]}:${match[2]}`;
}

function cleanEventId(value: unknown): string {
  if (typeof value !== "string") return "";
  const id = value.trim();
  if (!id || id.length > 1024 || /[\s/?#]/.test(id)) return "";
  return id;
}

function cleanTitle(value: unknown, fallback: string): string {
  const title = typeof value === "string" ? value.replace(/[\u0000-\u001F]+/g, " ").replace(/\s+/g, " ").trim() : "";
  return (title || fallback).slice(0, 80);
}

/** Keep at most a few dated reminders. Rows without a date are dropped. */
export function normaliseReminders(value: unknown, fallbackTitle: string): NoteReminder[] {
  if (!Array.isArray(value)) return [];
  const reminders: NoteReminder[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const date = cleanReminderDate(row.date);
    if (!date) continue;
    const rawId = typeof row.id === "string" ? row.id.trim() : "";
    reminders.push({
      id: /^[a-z0-9]{4,16}$/.test(rawId) ? rawId : noteReminderId(),
      title: cleanTitle(row.title, fallbackTitle),
      date,
      time: cleanReminderTime(row.time),
      eventId: cleanEventId(row.eventId),
    });
    if (reminders.length >= noteReminderLimit) break;
  }
  return reminders;
}

export function remindersHaveDates(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0) return true;
  return value.every((item) => item && typeof item === "object" && cleanReminderDate((item as { date?: unknown }).date) !== "");
}

export function reminderSortKey(reminder: { date: string; time: string }): string {
  return `${reminder.date}T${reminder.time || "00:00"}`;
}

export function earliestReminder(reminders: Array<{ date: string; time: string }>): string {
  return reminders.reduce((best, reminder) => {
    const key = reminderSortKey(reminder);
    return !best || key < best ? key : best;
  }, "");
}

export function reminderLabel(reminder: { date: string; time: string; title: string }): string {
  const [year, month, date] = reminder.date.split("-");
  const when = year && month && date ? `${date}/${month}/${year}` : reminder.date;
  return `Reminder ${when}${reminder.time ? ` ${reminder.time}` : ""}${reminder.title ? ` ${reminder.title}` : ""}`;
}
