import type { Query } from "@/lib/jobs/queries";
import { neonOwnsJobId } from "@/lib/platform/cutover/owned-check";
import { enqueueNotionBackup } from "@/lib/platform/cutover/outbox";
import { writeNeonJobPatch } from "@/lib/platform/cutover/neon-jobs";

function notionText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { date?: { start?: string }; url?: string; rich_text?: { text?: { content?: string } }[] };
  if (typeof row.date?.start === "string") return row.date.start;
  if (typeof row.url === "string") return row.url;
  return "";
}

/** Write a visit change for a post-cutoff job to the own database and queue the Notion backup. */
export async function writeOwnedVisitPatch(input: {
  jobId: string;
  visitId: string;
  properties: Record<string, unknown>;
  query: Query;
  notionPatch: () => Promise<boolean>;
}): Promise<boolean> {
  if (!(await neonOwnsJobId(input.jobId, input.query))) return input.notionPatch();
  const departed = notionText(input.properties["Departed At"]);
  const photos = notionText(input.properties.Photos);
  if (departed) await writeNeonJobPatch(input.jobId, { "Departed At": input.properties["Departed At"] }, input.query).catch(() => false);
  if (photos) {
    await input.query(
      `UPDATE platform.leaves SET photo_links = $2 WHERE replace(job_id, '-', '') = replace($1, '-', '')`,
      [input.jobId, photos],
    ).catch(() => undefined);
  }
  await enqueueNotionBackup({
    kind: "visit",
    notionId: input.visitId,
    payload: { properties: input.properties },
    query: input.query,
  });
  return true;
}

/** Save a job comment in the own database and queue the Notion backup comment. */
export async function writeOwnedJobComment(input: {
  jobId: string;
  text: string;
  query: Query;
  notionComment: () => Promise<boolean>;
}): Promise<boolean> {
  if (!(await neonOwnsJobId(input.jobId, input.query))) return input.notionComment();
  await input.query(
    `INSERT INTO platform.job_edits (id, job_id, business, actor, action, reason, before_text, after_text)
     VALUES ($1, $2, '', 'platform', 'job-comment', $3, '', $3)`,
    [crypto.randomUUID(), input.jobId, input.text.slice(0, 1900)],
  ).catch(() => undefined);
  await enqueueNotionBackup({
    kind: "job",
    notionId: input.jobId,
    payload: { comment: input.text.slice(0, 1900) },
    query: input.query,
  });
  return true;
}
