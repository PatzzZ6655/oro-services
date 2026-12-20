import { melbourneOffset } from "@/lib/platform/calendar/zone";

export type CalendarSource = "emoro" | "emporo" | "vicHoliday" | "chinaHoliday";

export const calendarCompanyFill = {
  emoro: "#a67c2d",
  emporo: "#2563eb",
  personal: "#111111",
  reminder: "#111111",
} as const;

export const calendarSources: { id: CalendarSource; label: string; fill: string }[] = [
  { id: "emoro", label: "Emoro", fill: calendarCompanyFill.emoro },
  { id: "emporo", label: "Emporo", fill: calendarCompanyFill.emporo },
  { id: "vicHoliday", label: "Vic Public Holiday", fill: "#111111" },
  { id: "chinaHoliday", label: "China Public Holiday", fill: "#111111" },
];

const hiddenKey = "oro-calendar-hidden";

export function isoWeekNumber(day: string): number {
  const date = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return 0;
  const thursday = new Date(date);
  thursday.setUTCDate(date.getUTCDate() + 3 - ((date.getUTCDay() + 6) % 7));
  const week1 = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((thursday.getTime() - week1.getTime()) / 86_400_000 - 3 + ((week1.getUTCDay() + 6) % 7)) / 7);
}

export function melbourneGmtLabel(day: string): string {
  const offset = melbourneOffset(day);
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(offset);
  if (!match) return "Melbourne";
  const hours = String(Number(match[2]));
  const gmt = match[3] === "00" ? `GMT${match[1]}${hours}` : `GMT${match[1]}${hours}:${match[3]}`;
  return `${gmt} Melbourne`;
}

export function durationLabel(start: string, end: string): string {
  if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end)) return "";
  const mins = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  let span = mins(end) - mins(start);
  if (span <= 0) span += 24 * 60;
  if (span % 60 === 0) return `${span / 60}h`;
  if (span < 60) return `${span}min`;
  return `${Math.floor(span / 60)}h ${span % 60}min`;
}

export function calendarQueryMatch(query: string, ...parts: Array<string | undefined>): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return parts.some((part) => (part ?? "").toLowerCase().includes(needle));
}

export function holidayVisible(source: "vic" | "china" | undefined, hidden: readonly CalendarSource[]): boolean {
  if (source === "china") return !hidden.includes("chinaHoliday");
  return !hidden.includes("vicHoliday");
}

export function readHiddenCalendars(storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage): CalendarSource[] {
  if (!storage) return [];
  try {
    const parsed = JSON.parse(storage.getItem(hiddenKey) || "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is CalendarSource => calendarSources.some((source) => source.id === item));
  } catch {
    return [];
  }
}

export function writeHiddenCalendars(hidden: CalendarSource[], storage: Pick<Storage, "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage): void {
  if (!storage) return;
  storage.setItem(hiddenKey, JSON.stringify(hidden));
}
