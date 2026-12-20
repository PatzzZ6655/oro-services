import type { Query } from "@/lib/jobs/queries";
import { neonPrimaryOn } from "@/lib/platform/cutover/flags";
import { neonOwnsJob } from "@/lib/platform/cutover/source";
import { loadNeonJobMeta } from "@/lib/platform/cutover/neon-jobs";
import { readNotionCreatedAt } from "@/lib/platform/jobs/created-at";
import { enqueueNotionBackup } from "@/lib/platform/cutover/outbox";
import { writeNeonJobPatch } from "@/lib/platform/cutover/neon-jobs";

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
  return neonOwnsJob(await cutoffCreatedAtForJob(jobId, query), env);
}

/**
 * Write a Notion-shaped job patch.
 * Post-cutoff jobs write the own database and queue the Notion backup.
 * Older jobs still patch Notion directly.
 */
export async function writeOwnedJobPatch(input: {
  jobId: string;
  properties: Record<string, unknown>;
  notionPatch: () => Promise<boolean>;
  query?: Query | null;
}): Promise<boolean> {
  if (!(await neonOwnsJobId(input.jobId, input.query))) return input.notionPatch();
  const wrote = await writeNeonJobPatch(input.jobId, input.properties, input.query).catch(() => false);
  if (!wrote) return false;
  const meta = await loadNeonJobMeta(input.jobId, input.query).catch(() => null);
  await enqueueNotionBackup({
    kind: "job",
    notionId: input.jobId,
    payload: { properties: input.properties, title: meta?.title ?? "", address: meta?.address ?? "", phone: meta?.phone ?? "", createdAt: meta?.createdAt || await cutoffCreatedAtForJob(input.jobId, input.query) },
    subject: { title: meta?.title ?? "", address: meta?.address ?? "", phone: meta?.phone ?? "", createdAt: meta?.createdAt || await cutoffCreatedAtForJob(input.jobId, input.query) },
    query: input.query,
  });
  return true;
}
