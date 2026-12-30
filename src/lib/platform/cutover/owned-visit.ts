import { openN2Runtime,assertN2CalendarJob } from "./n2-runtime";
import { notionExitGuardOn } from "./flags";
import { resolveN1Owner, strictPageId, N1OwnershipHold } from "./n1-ownership";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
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
type VisitPatchInput = {
  jobId: string;
  visitId: string;
  properties: Record<string, unknown>;
  query: Query;
  notionPatch: () => Promise<boolean>;
  queueBackup?: boolean;
};
export async function writeOwnedVisitPatch(input:VisitPatchInput):Promise<boolean>{
 try{
  const n2=await openN2Runtime(input.query);
  if(!notionExitGuardOn()&&!n2)return applyVisitPatch(input);
  if(n2)await assertN2CalendarJob(n2,{jobId:input.jobId});
  const owner=await resolveN1Owner({jobId:input.jobId,query:input.query});
  if(owner.source==="notion")return input.notionPatch();
  return await runQueryTransaction(input.query,async tx=>{
   await tx("SELECT pg_advisory_xact_lock(hashtext($1))",["n1-copy:job:"+strictPageId(owner.id)]);
   const current=await resolveN1Owner({jobId:owner.id,business:owner.business,query:tx});
   if(current.source!=="neon")throw new N1OwnershipHold("visit_owner_changed");
   if(n2)await assertN2CalendarJob(tx,{jobId:current.id,business:current.business});
   const visits=await tx<{id:string;job_id:string}>("SELECT id,job_id FROM platform.job_visits WHERE lower(replace(id,'-',''))=lower(replace($1,'-','')) AND coalesce(inactive,false)=false FOR UPDATE",[input.visitId]);
   if(visits.length!==1||strictPageId(visits[0]?.job_id)!==strictPageId(owner.id))throw new N1OwnershipHold("visit_ownership_unverified");
   return applyVisitPatch({...input,jobId:owner.id,visitId:visits[0]!.id,query:tx},true);
  });
 }catch{return false}
}
async function applyVisitPatch(input:VisitPatchInput,strict=false):Promise<boolean>{
  if (!strict && !(await neonOwnsJobId(input.jobId, input.query))) return input.notionPatch();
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
    const wrote=await writeNeonJobPatch(input.jobId, { "Departed At": input.properties["Departed At"] }, input.query).catch(() => false);
    if(strict&&!wrote)throw new N1OwnershipHold("visit_job_patch_failed");
    const visits = await input.query<{ position: number | null }>(
      `SELECT position FROM platform.job_visits WHERE replace(id, '-', '') = replace($1, '-', '') LIMIT 1`,
      [input.visitId],
    ).catch(e=>{if(strict)throw e;return []});
    await input.query(
      `INSERT INTO platform.departures (job_id, visit_number, departed_at, notion_visit_id, result_text)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (job_id) DO UPDATE SET
         departed_at = EXCLUDED.departed_at,
         notion_visit_id = EXCLUDED.notion_visit_id,
         result_text = CASE WHEN EXCLUDED.result_text <> '' THEN EXCLUDED.result_text ELSE platform.departures.result_text END`,
      [input.jobId, visits[0]?.position ?? 0, departed, input.visitId, resultText],
    ).catch(e=>{if(strict)throw e});
  } else if (resultText) {
    await input.query(
      `UPDATE platform.departures SET result_text = $2 WHERE replace(job_id, '-', '') = replace($1, '-', '')`,
      [input.jobId, resultText],
    ).catch(e=>{if(strict)throw e});
  }
  if (leftAt || outcome || photos || resultText) {
    const rows=await input.query<{visit_id:string}>(
      `INSERT INTO platform.leaves (visit_id, job_id, outcome, left_at, result_text, photo_links)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (visit_id) DO UPDATE SET
         outcome = CASE WHEN EXCLUDED.outcome <> '' THEN EXCLUDED.outcome ELSE platform.leaves.outcome END,
         left_at = CASE WHEN EXCLUDED.left_at > '1970-01-01'::timestamptz THEN EXCLUDED.left_at ELSE platform.leaves.left_at END,
         result_text = CASE WHEN EXCLUDED.result_text <> '' THEN EXCLUDED.result_text ELSE platform.leaves.result_text END,
         photo_links = CASE WHEN EXCLUDED.photo_links <> '' THEN EXCLUDED.photo_links ELSE platform.leaves.photo_links END
         ${strict?"WHERE platform.leaves.job_id=EXCLUDED.job_id RETURNING visit_id":""}`,
      [input.visitId, input.jobId, outcome, leftAt || "1970-01-01T00:00:00.000Z", resultText, photos],
    ).catch(e=>{if(strict)throw e;return []});
    if(strict&&rows.length!==1)throw new N1OwnershipHold("visit_leave_identity_conflict");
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
type VisitCreateInput={
  business: string;
  jobId: string;
  properties: Record<string, unknown>;
  query: Query;
  notionCreate: () => Promise<string | null>;
};
export async function writeOwnedVisitCreate(input:VisitCreateInput):Promise<string|null>{
 if(input.business!=="emoro"&&input.business!=="emporo")return null;
 try{
  const n2=await openN2Runtime(input.query);
  if(!notionExitGuardOn()&&!n2)return applyVisitCreate(input);
  if(n2)await assertN2CalendarJob(n2,{jobId:input.jobId,business:input.business});
  const owner=await resolveN1Owner({jobId:input.jobId,business:input.business,query:input.query});
  if(owner.source==="notion")return input.notionCreate();
  return await runQueryTransaction(input.query,async tx=>{
   await tx("SELECT pg_advisory_xact_lock(hashtext($1))",["n1-copy:job:"+strictPageId(owner.id)]);
   const current=await resolveN1Owner({jobId:owner.id,business:owner.business,query:tx});
   if(current.source!=="neon")throw new N1OwnershipHold("visit_owner_changed");
   if(n2)await assertN2CalendarJob(tx,{jobId:current.id,business:current.business});
   return applyVisitCreate({...input,jobId:owner.id,query:tx},true);
  });
 }catch{return null}
}
async function applyVisitCreate(input:VisitCreateInput,strict=false):Promise<string|null>{
  if (!strict && !(await neonOwnsJobId(input.jobId, input.query))) return input.notionCreate();
  const visitId = crypto.randomUUID();
  const number = input.properties["Visit #"] && typeof input.properties["Visit #"] === "object"
    ? (input.properties["Visit #"] as { number?: unknown }).number
    : 0;
  const departed = notionDate(input.properties["Departed At"]);
  if(strict){
    if(typeof number!=="number"||!Number.isInteger(number)||number<1)throw new N1OwnershipHold("visit_position_unverified");
    const old=await input.query("SELECT id FROM platform.job_visits WHERE lower(replace(job_id,'-',''))=lower(replace($1,'-','')) AND position=$2 AND coalesce(inactive,false)=false FOR UPDATE",[input.jobId,number]);
    if(old.length!==0)throw new N1OwnershipHold("visit_position_already_occupied");
  }
  await input.query(
    `INSERT INTO platform.job_visits (id, job_id, position, visit_date, visit_time, place, event_id)
     VALUES ($1, $2, $3, $4, '', '', '')`,
    [visitId, input.jobId, typeof number === "number" ? number : 0, departed.slice(0, 10)],
  ).catch(e=>{if(strict)throw e});
  if (departed) {
    await input.query(
      `UPDATE platform.departures SET notion_visit_id = $2, departed_at = $3 WHERE replace(job_id, '-', '') = replace($1, '-', '')`,
      [input.jobId, visitId, departed],
    ).catch(e=>{if(strict)throw e});
  }
  const patched=await (strict?applyVisitPatch:writeOwnedVisitPatch)({
    jobId: input.jobId,
    visitId,
    properties: input.properties,
    query: input.query,
    notionPatch: async () => true,
    queueBackup: false,
  },strict);
  if(strict&&!patched)throw new N1OwnershipHold("visit_create_patch_failed");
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
