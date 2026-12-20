import type { Business } from "@/lib/jobs-app/types";

const notionVersion = "2025-09-03";

const visits: Record<Business, string> = {
  emoro: "41e91037-f9ca-8149-a2af-000bdea154a6",
  emporo: "41e91037-f9ca-8122-bd4c-000bef5afe1a",
};

export type VisitDepartRow = {
  number: number;
  departedAt: string;
  on: string;
};

function dateStart(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const start = (value as { date?: { start?: unknown } }).date?.start;
  return typeof start === "string" ? start : "";
}

function melbourneDay(value: string): string {
  const date = new Date(value);
  if (!value.trim() || Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

/**
 * Today's visit when one is dated today, otherwise the latest visit.
 * The tick is that visit's Departed At, and only when our Depart flow wrote one.
 */
export function departTickAt(rows: readonly VisitDepartRow[], now = new Date()): string {
  const today = melbourneDay(now.toISOString());
  const todayVisit = rows.find((row) => melbourneDay(row.on) === today || melbourneDay(row.departedAt) === today);
  const chosen = todayVisit ?? [...rows].sort((left, right) => right.number - left.number)[0];
  return chosen?.departedAt.trim() ?? "";
}

function rowFrom(properties: Record<string, unknown> | undefined): VisitDepartRow {
  const numberValue = properties?.["Visit #"];
  const number = numberValue && typeof numberValue === "object" && typeof (numberValue as { number?: unknown }).number === "number"
    ? (numberValue as { number: number }).number
    : 0;
  const departedAt = dateStart(properties?.["Departed At"]);
  const on = dateStart(properties?.Date) || dateStart(properties?.["Visit Date"]) || dateStart(properties?.["Scheduled Date"]);
  return { number, departedAt, on };
}

/** Reads visit Departed At. Nothing is written. */
export async function loadVisitDepartedAt(business: Business, jobId: string, fetchImpl: typeof fetch = fetch, now = new Date()): Promise<string> {
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(jobId)) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return "";
    const job = await opened.query<{ departed_at: string | null }>(
      `SELECT departed_at FROM platform.jobs WHERE replace(notion_id, '-', '') = replace($1, '-', '') LIMIT 1`,
      [jobId],
    ).catch(() => []);
    const rows = await opened.query<{ position: number | null; visit_date: string | null }>(
      `SELECT position, visit_date FROM platform.job_visits
       WHERE replace(coalesce(job_id, ''), '-', '') = replace($1, '-', '')`,
      [jobId],
    ).catch(() => []);
    const departed = (job[0]?.departed_at ?? "").trim();
    return departTickAt(rows.map((row) => ({ number: row.position ?? 0, departedAt: departed, on: row.visit_date ?? "" })), now);
  }
  const secret = process.env.NOTION_TOKEN?.trim() ?? "";
  const source = visits[business];
  const id = jobId.trim();
  if (!secret || !source || !id) return "";
  try {
    const response = await fetchImpl(`https://api.notion.com/v1/data_sources/${source}/query`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": notionVersion },
      body: JSON.stringify({
        page_size: 20,
        filter: { property: "Job", relation: { contains: id } },
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return "";
    const json = (await response.json().catch(() => null)) as { results?: { properties?: Record<string, unknown> }[] } | null;
    return departTickAt((json?.results ?? []).map((row) => rowFrom(row.properties)), now);
  } catch {
    return "";
  }
}
