/** Jobs created after this Melbourne calendar day use the own database when the cutover flag is on. */
export const neonPrimaryAfterDay = "2026-12-07";

const melbourne = "Australia/Melbourne";

/** Melbourne calendar day for a job creation stamp. Empty when the stamp is missing or unreadable. */
export function melbourneCreatedDay(value: string | Date | null | undefined): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    return new Intl.DateTimeFormat("en-CA", { timeZone: melbourne, year: "numeric", month: "2-digit", day: "2-digit" }).format(value);
  }
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: melbourne, year: "numeric", month: "2-digit", day: "2-digit" }).format(parsed);
}

/**
 * True only when the job was created after 7 December 2026 in Australia/Melbourne.
 * A missing or unreadable creation time stays on Notion.
 */
export function ownDatabaseForCreatedAt(createdAt: string | Date | null | undefined): boolean {
  const day = melbourneCreatedDay(createdAt);
  return Boolean(day) && day > neonPrimaryAfterDay;
}
