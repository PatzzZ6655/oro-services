import type { Query } from "@/lib/jobs/queries";
import { neonPrimaryOn } from "@/lib/platform/cutover/flags";
import { ownDatabaseForCreatedAt } from "@/lib/platform/cutover/cutoff";
import { loadNeonJobMeta } from "@/lib/platform/cutover/neon-jobs";
import { readNotionCreatedAt } from "@/lib/platform/jobs/created-at";

/** Job creation time for the cutoff. Own-database time wins when present; otherwise Notion created_time. */
export async function cutoffCreatedAtForJob(jobId: string, query?: Query | null): Promise<string> {
  const meta = await loadNeonJobMeta(jobId, query).catch(() => null);
  const copied = (meta?.createdAt ?? "").trim();
  if (copied) return copied;
  return readNotionCreatedAt(jobId);
}

/** True when the primary flag is on and this job was created after 7 December 2026 in Melbourne. */
export async function neonOwnsJobId(jobId: string, query?: Query | null, env: object = process.env): Promise<boolean> {
  if (!neonPrimaryOn(env) || !jobId.trim()) return false;
  return neonPrimaryOn(env) && ownDatabaseForCreatedAt(await cutoffCreatedAtForJob(jobId, query));
}
