import type { Query } from "@/lib/jobs/queries";
import { neonOwnsJobId } from "@/lib/platform/cutover/owned-check";
import { enqueueNotionBackup } from "@/lib/platform/cutover/outbox";
import { writeNeonJobPatch } from "@/lib/platform/cutover/neon-jobs";

function notionDate(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const start = (value as { date?: { start?: unknown } }).date?.start;
  return typeof start === "string" ? start : "";
}

function notionUrl(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const url = (value as { url?: unknown }).url;
  return typeof url === "string" ? url : "";
}

function notionSelect(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const name = (value as { select?: { name?: unknown } }).select?.name;
  return typeof name === "string" ? name : "";
}

function notionRich(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const parts = (value as { rich_text?: { text?: { content?: string } }[] }).rich_text;
  if (!Array.isArray(parts)) return "";
  return parts.map((part) => part.text?.content ?? "").join("");
}

function stampOrEmpty(value: string | Date | null | undefined): string {
  if (!value) return "";
  const text = value instanceof Date ? value.toISOString() : String(value);
  if (!text || text.startsWith("1970-01-01")) return "";
  return text;
}

/** Write a visit change for a post-cutoff job to the own database and queue the Notion backup. */
export async function writeOwnedVisitPatch(input: {
  jobId: string;
  visitId: string;
  properties: Record<string, unknown>;
  query: Query;
  notionPatch: () => Promise<boolean>;
  queueBackup?: boolean;
}): Promise<boolean> {
  if (!(await neonOwnsJobId(input.jobId, input.query))) return input.notionPatch();
  const departed = notionDate(input.properties["Departed At"]);
  const leftAt = notionDate(input.properties["Left At"]);
  const photos = notionUrl(input.properties.Photos);
  const outcome = notionSelect(input.properties.Outcome);
  const notes = notionRich(input.properties.Notes);
  const checklist = notionRich(input.properties.Checklist);
  const issues = notionRich(input.properties["Issues Found"]);
  const resultText = notes || checklist || issues
    ? JSON.stringify({ notes, checklist, issues })
    : "";
  if (departed) {
    await writeNeonJobPatch(input.jobId, { "Departed At": input.properties["Departed At"] }, input.query).catch(() => false);
    const visits = await input.query<{ position: number | null }>(
      `SELECT position FROM platform.job_visits WHERE replace(id, '-', '') = replace($1, '-', '') LIMIT 1`,
      [input.visitId],
    ).catch(() => []);
    await input.query(
      `INSERT INTO platform.departures (job_id, visit_number, departed_at, notion_visit_id, result_text)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (job_id) DO UPDATE SET
         departed_at = EXCLUDED.departed_at,
         notion_visit_id = EXCLUDED.notion_visit_id,
         result_text = CASE WHEN EXCLUDED.result_text <> '' THEN EXCLUDED.result_text ELSE platform.departures.result_text END`,
      [input.jobId, visits[0]?.position ?? 0, departed, input.visitId, resultText],
    ).catch(() => undefined);
  } else if (resultText) {
    await input.query(
      `UPDATE platform.departures SET result_text = $2 WHERE replace(job_id, '-', '') = replace($1, '-', '')`,
      [input.jobId, resultText],
    ).catch(() => undefined);
  }
  if (leftAt || outcome || photos || resultText) {
    await input.query(
      `INSERT INTO platform.leaves (visit_id, job_id, outcome, left_at, result_text, photo_links)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (visit_id) DO UPDATE SET
         outcome = CASE WHEN EXCLUDED.outcome <> '' THEN EXCLUDED.outcome ELSE platform.leaves.outcome END,
         left_at = CASE WHEN EXCLUDED.left_at > '1970-01-01'::timestamptz THEN EXCLUDED.left_at ELSE platform.leaves.left_at END,
         result_text = CASE WHEN EXCLUDED.result_text <> '' THEN EXCLUDED.result_text ELSE platform.leaves.result_text END,
         photo_links = CASE WHEN EXCLUDED.photo_links <> '' THEN EXCLUDED.photo_links ELSE platform.leaves.photo_links END`,
      [input.visitId, input.jobId, outcome, leftAt || "1970-01-01T00:00:00.000Z", resultText, photos],
    ).catch(() => undefined);
  }
  if (input.queueBackup !== false) {
    await enqueueNotionBackup({
      kind: "visit",
      notionId: input.visitId,
      payload: { properties: input.properties },
      query: input.query,
    });
  }
  return true;
}

const visitSources: Record<string, string> = {
  emoro: "41e91037-f9ca-8149-a2af-000bdea154a6",
  emporo: "41e91037-f9ca-8122-bd4c-000bef5afe1a",
};

/** Create a visit row for a post-cutoff job and queue the Notion backup. */
export async function writeOwnedVisitCreate(input: {
  business: string;
  jobId: string;
  properties: Record<string, unknown>;
  query: Query;
  notionCreate: () => Promise<string | null>;
}): Promise<string | null> {
  if (!(await neonOwnsJobId(input.jobId, input.query))) return input.notionCreate();
  const visitId = crypto.randomUUID();
  const number = input.properties["Visit #"] && typeof input.properties["Visit #"] === "object"
    ? (input.properties["Visit #"] as { number?: unknown }).number
    : 0;
  const departed = notionDate(input.properties["Departed At"]);
  await input.query(
    `INSERT INTO platform.job_visits (id, job_id, position, visit_date, visit_time, place, event_id)
     VALUES ($1, $2, $3, $4, '', '', '')`,
    [visitId, input.jobId, typeof number === "number" ? number : 0, departed.slice(0, 10)],
  ).catch(() => undefined);
  if (departed) {
    await input.query(
      `UPDATE platform.departures SET notion_visit_id = $2, departed_at = $3 WHERE replace(job_id, '-', '') = replace($1, '-', '')`,
      [input.jobId, visitId, departed],
    ).catch(() => undefined);
  }
  await writeOwnedVisitPatch({
    jobId: input.jobId,
    visitId,
    properties: input.properties,
    query: input.query,
    notionPatch: async () => true,
    queueBackup: false,
  });
  await enqueueNotionBackup({
    kind: "visit",
    business: input.business,
    notionId: visitId,
    payload: {
      create: {
        dataSourceId: visitSources[input.business] ?? "",
        localId: visitId,
        properties: input.properties,
      },
    },
    query: input.query,
  });
  return visitId;
}

/** Latest open visit for a post-cutoff job, from the own database. */
export async function readOwnedOpenVisit(jobId: string, query: Query): Promise<{ id: string; photos: string } | null> {
  const visits = await query<{ id: string }>(
    `SELECT id FROM platform.job_visits WHERE replace(job_id, '-', '') = replace($1, '-', '') ORDER BY position DESC LIMIT 1`,
    [jobId],
  ).catch(() => []);
  const visit = visits[0];
  if (!visit) return null;
  const leave = await readOwnedLeave(jobId, query);
  if (leave && leave.visitId.replace(/-/g, "") === visit.id.replace(/-/g, "") && leave.leftAt) return null;
  return { id: visit.id, photos: leave?.photos ?? "" };
}

/** Read the latest leave row for a post-cutoff job. */
export async function readOwnedLeave(jobId: string, query: Query): Promise<{ visitId: string; leftAt: string; photos: string; outcome: string } | null> {
  const rows = await query<{ visit_id: string; left_at: string | Date | null; photo_links: string | null; outcome: string | null }>(
    `SELECT visit_id, left_at, photo_links, outcome FROM platform.leaves
     WHERE replace(job_id, '-', '') = replace($1, '-', '')
     ORDER BY left_at DESC LIMIT 1`,
    [jobId],
  ).catch(() => []);
  const row = rows[0];
  if (!row) return null;
  return {
    visitId: row.visit_id,
    leftAt: stampOrEmpty(row.left_at),
    photos: row.photo_links ?? "",
    outcome: row.outcome ?? "",
  };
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
