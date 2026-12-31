import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";

const notionVersion = "2025-09-03";

/** Keep a stored creation time. Fill it only when the stored value is empty. */
export const keepJobCreatedAtSql = "notion_created_at = COALESCE(platform.jobs.notion_created_at, EXCLUDED.notion_created_at)";

/** Notion creation time when present; otherwise the time the own platform stores the job. */
export function ownPlatformCreatedAt(notionCreatedAt: string | null | undefined, now = new Date()): string {
  const trimmed = (notionCreatedAt ?? "").trim();
  return trimmed || now.toISOString();
}

/** Reads a Notion page creation time. Does not write Notion or the database. */
export async function readNotionCreatedAt(pageId: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  if (neonOnlyOn()) return "";
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  const id = pageId.trim();
  if (!token || !id) return "";
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${id}`, {
    method: "GET",
    headers: { authorization: `Bearer ${token}`, "notion-version": notionVersion },
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!response?.ok) return "";
  const json = (await response.json().catch(() => null)) as { created_time?: unknown } | null;
  return typeof json?.created_time === "string" ? json.created_time : "";
}

/** Creation time for a job written by the own platform. */
export async function createdAtForOwnJob(jobId: string, knownNotionCreatedAt = "", fetchImpl: typeof fetch = fetch, owned: { query?: Query; business?: Business } = {}): Promise<string | null> {
  if (neonOnlyOn()) {
    const { resolveN1Owner, strictPageId, N1OwnershipHold } = await import("@/lib/platform/cutover/n1-ownership");
    const owner = await resolveN1Owner({ jobId, business: owned.business, query: owned.query, mode: "read" });
    if (owner.source !== "neon" || strictPageId(owner.id) !== strictPageId(jobId)) throw new N1OwnershipHold("creation_identity_unverified");
    // Unknown historical dates stay unknown. New native jobs set their own creation time at intake.
    return owner.createdAt || null;
  }
  const known = knownNotionCreatedAt.trim();
  if (known) return known;
  return ownPlatformCreatedAt(await readNotionCreatedAt(jobId, fetchImpl));
}
