/** The Australia/Melbourne offset for a calendar day, including daylight saving. */
export function melbourneOffset(date: string): string {
  const day = date.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "";
  const utc = new Date(`${day}T00:00:00.000Z`);
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(utc);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const local = Date.UTC(pick("year"), pick("month") - 1, pick("day"), pick("hour"), pick("minute"));
  const minutes = Math.round((local - utc.getTime()) / 60_000);
  const sign = minutes >= 0 ? "+" : "-";
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

/** A Melbourne clock time with the offset for that day. */
export function melbourneDateTime(date: string, time: string): string {
  const day = date.slice(0, 10);
  const clock = /^\d{2}:\d{2}$/.test(time) ? time : "";
  if (!clock) return day;
  return `${day}T${clock}:00${melbourneOffset(day)}`;
}
