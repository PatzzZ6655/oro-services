import type { Business } from "@/lib/jobs-app/types";

const notionVersion = "2025-09-03";

/** Make writes the job photo folder onto each visit as Photos. These databases are only read. */
const visits: Record<Business, string> = {
  emoro: "41e91037-f9ca-8149-a2af-000bdea154a6",
  emporo: "41e91037-f9ca-8122-bd4c-000bef5afe1a",
};

export function visitPhotoUrl(properties: Record<string, unknown> | undefined): string {
  const value = properties?.Photos;
  if (!value || typeof value !== "object") return "";
  const url = (value as { url?: unknown }).url;
  return typeof url === "string" && url.trim().startsWith("https://") ? url.trim() : "";
}

function departedAt(properties: Record<string, unknown> | undefined): string {
  const value = properties?.["Departed At"];
  if (!value || typeof value !== "object") return "";
  const start = (value as { date?: { start?: unknown } }).date?.start;
  return typeof start === "string" ? start : "";
}

/** The newest visit that already has a photo folder. Visits without a link are skipped. */
export function latestVisitPhoto(rows: readonly { url: string; at: string }[]): string {
  const dated = rows.filter((row) => row.url.startsWith("https://"));
  dated.sort((left, right) => (left.at < right.at ? 1 : left.at > right.at ? -1 : 0));
  return dated[0]?.url ?? "";
}

/** Reads the gallery link Make already stored. Nothing is written to Notion. */
export async function loadJobPhotoGallery(business: Business, jobId: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(jobId)) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return "";
    const rows = await opened.query<{ photo_links: string | null }>(
      `SELECT photo_links FROM platform.leaves WHERE replace(job_id, '-', '') = replace($1, '-', '') ORDER BY left_at DESC LIMIT 1`,
      [jobId],
    ).catch(() => []);
    const link = (rows[0]?.photo_links ?? "").split(/\s+/).find((part) => part.startsWith("https://")) ?? "";
    return link;
  }
  const secret = process.env.NOTION_TOKEN?.trim() ?? "";
  const source = visits[business];
  if (!secret || !source || !jobId.trim()) return "";
  const response = await fetchImpl(`https://api.notion.com/v1/data_sources/${source}/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({
      page_size: 20,
      filter: { property: "Job", relation: { contains: jobId.trim() } },
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return "";
  const json = (await response.json().catch(() => null)) as { results?: { properties?: Record<string, unknown> }[] } | null;
  const rows = (json?.results ?? []).map((row) => ({ url: visitPhotoUrl(row.properties), at: departedAt(row.properties) }));
  return latestVisitPhoto(rows);
}
