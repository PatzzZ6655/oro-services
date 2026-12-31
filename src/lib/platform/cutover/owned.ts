import type { Query } from "@/lib/jobs/queries";
import { cutoffCreatedAtForJob, neonOwnsJobId } from "@/lib/platform/cutover/owned-check";
import { loadNeonJobMeta, writeNeonJobPatch } from "@/lib/platform/cutover/neon-jobs";
import { enqueueNotionBackup } from "@/lib/platform/cutover/outbox";
import { sanitizeNotionDateProperties } from "@/lib/platform/notion-date";

export { cutoffCreatedAtForJob, neonOwnsJobId };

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
  expectedStatus?: string;
}): Promise<boolean> {
  if (!(await neonOwnsJobId(input.jobId, input.query))) return input.notionPatch();
  const properties = sanitizeNotionDateProperties(input.properties);
  const wrote = await writeNeonJobPatch(input.jobId, properties, input.query, input.expectedStatus).catch(() => false);
  if (!wrote) return false;
  const meta = await loadNeonJobMeta(input.jobId, input.query).catch(() => null);
  const createdAt = meta?.createdAt || await cutoffCreatedAtForJob(input.jobId, input.query);
  await enqueueNotionBackup({
    kind: "job",
    notionId: input.jobId,
    payload: { properties, title: meta?.title ?? "", address: meta?.address ?? "", phone: meta?.phone ?? "", createdAt },
    subject: { title: meta?.title ?? "", address: meta?.address ?? "", phone: meta?.phone ?? "", createdAt },
    query: input.query,
  });
  return true;
}
