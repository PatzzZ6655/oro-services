import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { melbourneDepartStamp } from "@/lib/platform/depart/plan";
import { patchJob } from "@/lib/jobs-app/job-record";
import { ensureVisitPhotoFolder } from "@/lib/platform/depart/run";
import type { Business } from "@/lib/jobs-app/types";
import { departureFromRow, type DepartureRow, type OpenDeparture } from "@/lib/jobs-app/open-departure-pick";
import { dayStepFromFacts, type DayStep } from "@/lib/jobs-app/sms-reply-link";
import { plainJobId } from "@/lib/jobs-app/visit";

export { departureFromRow, leaveNeedsServerVisit, pickOpenDeparture, type OpenDeparture } from "@/lib/jobs-app/open-departure-pick";

const openSql = `SELECT d.job_id, d.departed_at, COALESCE(j.business, '') AS business, COALESCE(j.title, '') AS title,
      COALESCE(j.address, '') AS address, COALESCE(d.result_text, '') AS result_text
    FROM platform.departures d
    LEFT JOIN platform.jobs j ON replace(j.notion_id, '-', '') = replace(d.job_id, '-', '')
    WHERE d.departed_at > TIMESTAMPTZ '2001-01-01'
      AND NOT EXISTS (
        SELECT 1 FROM platform.leaves l
        WHERE replace(l.job_id, '-', '') = replace(d.job_id, '-', '')
          AND l.left_at >= d.departed_at
      )
      AND ($1::text = '' OR replace(d.job_id, '-', '') = replace($1::text, '-', ''))
    ORDER BY d.departed_at DESC
    LIMIT 40`;

async function copyQuery(): Promise<Query | null> {
  const opened = await openBillingQuery();
  if (!opened || opened.branch === productionBranchId || opened.branch !== testBranchId) return null;
  if(await runtimeSchemaVerified(opened.query,"openDeparture"))return opened.query;
  for (const file of ["029_departures.sql", "030_leaves.sql", "041_flow_skips.sql"]) {
    const source = readFileSync(join(process.cwd(), "db/migrations", file), "utf8");
    for (const statement of sqlStatements(source)) {
      if (statement.trim()) await opened.query(statement);
    }
  }
  return opened.query;
}

export async function loadOpenDepartures(jobId = ""): Promise<OpenDeparture[]> {
  try {
    const query = await copyQuery();
    if (!query) return [];
    const rows = await query<DepartureRow>(openSql, [jobId]);
    return rows.flatMap((row) => {
      const visit = departureFromRow(row);
      return visit ? [visit] : [];
    });
  } catch {
    return [];
  }
}

/** Job and schedule screens use the same open-visit evidence as Today.
 * Read-only; unlike the historical workflow bootstrap, this never executes DDL.
 * Missing or conflicting identity must not imply a visit is open. */
export async function readVerifiedOpenDeparture(query:Query,jobId:string,business:Business):Promise<boolean>{
  if(!plainJobId(jobId))return false;
  const rows=await query<DepartureRow>(openSql,[jobId]);
  const scoped=rows.filter(row=>plainJobId(row.job_id)===plainJobId(jobId));
  if(scoped.some(row=>{
    if(row.business!==business||departureFromRow(row)?.business!==business)return true;
    try{
      const recorded=JSON.parse(row.result_text??"")?.business;
      return (recorded==="emoro"||recorded==="emporo")&&recorded!==business;
    }catch{return false}
  }))return false;
  return scoped.length>0;
}
export async function hasVerifiedOpenDeparture(jobId:string,business:Business):Promise<boolean>{
  try{
    const opened=await openBillingQuery();
    if(!opened||opened.branch!==testBranchId)return false;
    return await readVerifiedOpenDeparture(opened.query,jobId,business);
  }catch{return false}
}

const skipFail = { ok: false as const, message: "The departure was not skipped. Nothing was sent." };

/** Stores the skip. Later folder and Notion writes must not turn a stored skip into an error. */
export async function writeSkippedDeparture(
  query: Query,
  input: { jobId: string; business: Business; title: string; address: string; status: string; departedAt: string },
  followUp?: () => Promise<unknown>,
): Promise<{ ok: true; visit: OpenDeparture; status: string; sends: false } | { ok: false; message: string }> {
  const note = JSON.stringify({ skipped: true, business: input.business, jobTitle: input.title, address: input.address });
  try {
    await query(
      `INSERT INTO platform.departures (job_id, visit_number, departed_at, notion_visit_id, result_text)
       VALUES ($1, 1, $2, '', $3)
       ON CONFLICT (job_id) DO UPDATE
         SET departed_at = EXCLUDED.departed_at, result_text = EXCLUDED.result_text
         WHERE platform.departures.notion_visit_id = ''`,
      [input.jobId, input.departedAt, note],
    );
  } catch {
    return skipFail;
  }
  await query(
    `UPDATE platform.jobs
     SET departed_at = $2, depart_skipped_at = COALESCE(depart_skipped_at, $2::timestamptz)
     WHERE replace(notion_id, '-', '') = replace($1, '-', '')`,
    [input.jobId, input.departedAt],
  ).catch(() => []);
  const day = input.departedAt.slice(0, 10);
  const time = input.departedAt.slice(11, 16);
  await query(
    `INSERT INTO platform.job_visits (id, job_id, position, visit_date, visit_time)
     VALUES ($1, $2, 1, $3, $4)
     ON CONFLICT (id) DO NOTHING`,
    [`skip-${plainJobId(input.jobId)}`, input.jobId, day, time],
  ).catch(() => []);
  await followUp?.().catch(() => undefined);
  return { ok: true, visit: { business: input.business, jobId: input.jobId, title: input.title, address: input.address, departedAt: input.departedAt }, status: input.status, sends: false };
}

/** Find or create the photo folder and remember the visit id. Safe to call again. */
export async function attachSkippedPhotoFolder(input: { jobId: string; business: Business; title: string; query?: Query }): Promise<void> {
  try {
    const query = input.query ?? await copyQuery();
    const linked = await ensureVisitPhotoFolder({ business: input.business, jobId: input.jobId, title: input.title }).catch(() => null);
    if (!query || !linked?.visitId) return;
    await query(
      `UPDATE platform.departures SET notion_visit_id = $2 WHERE job_id = $1 AND notion_visit_id = ''`,
      [input.jobId, linked.visitId],
    );
  } catch {
    // The skip is already stored.
  }
}

/** A skipped departure uses the same status move as Depart and can be finished by Leave. Nothing is sent. */
export async function recordSkippedDeparture(input: { jobId: string; business?: string; title?: string; address?: string; status?: string; now?: Date; linkNow?: boolean }): Promise<{ ok: true; visit: OpenDeparture; status: string; sends: false } | { ok: false; message: string }> {
  const now = input.now ?? new Date();
  const departedAt = melbourneDepartStamp(now);
  const status = (input.status ?? "").trim();
  const business: Business = input.business === "emporo" ? "emporo" : "emoro";
  const title = (input.title || input.address || "Job").slice(0, 200);
  const address = (input.address ?? "").slice(0, 300);
  const query = await copyQuery();
  if (!query) return skipFail;
  const saved = await writeSkippedDeparture(query, { jobId: input.jobId, business, title, address, status, departedAt }, input.linkNow === false ? undefined : () => attachSkippedPhotoFolder({ jobId: input.jobId, business, title, query }));
  if (!saved.ok) return saved;
  await patchJob(input.jobId, { "Departed At": { date: { start: departedAt } } }).catch(() => false);
  return saved;
}

/** Keep a successful departure readable by Leave. A failure here does not undo the departure. */
export async function rememberOpenDeparture(input: { jobId: string; business: Business; title: string; address: string; departedAt: string }): Promise<void> {
  const departedAt = input.departedAt.trim();
  if (!input.jobId.trim() || !departedAt) return;
  try {
    const query = await copyQuery();
    if (!query) return;
    const note = JSON.stringify({ business: input.business, jobTitle: input.title, address: input.address });
    await query(
      `INSERT INTO platform.departures (job_id, visit_number, departed_at, notion_visit_id, result_text)
       VALUES ($1, 1, $2, '', $3)
       ON CONFLICT (job_id) DO NOTHING`,
      [input.jobId, departedAt, note],
    );
  } catch {
    // The departure itself already succeeded.
  }
}

/** Today's departure and leave for one job. A missing copy still uses the Notion time. */
export async function loadJobDayStep(jobId: string, notionDepartedAt = "", now = new Date()): Promise<DayStep> {
  const blank = dayStepFromFacts({ now, notionDepartedAt });
  try {
    const query = await copyQuery();
    if (!query || !jobId.trim()) return blank;
    const departures = await query<{ departed_at: Date | string | null; result_text: string | null }>(
      `SELECT departed_at, result_text FROM platform.departures WHERE replace(job_id, '-', '') = replace($1, '-', '')`,
      [jobId],
    );
    const leaves = await query<{ left_at: Date | string | null }>(
      `SELECT left_at FROM platform.leaves WHERE replace(job_id, '-', '') = replace($1, '-', '') ORDER BY left_at DESC LIMIT 1`,
      [jobId],
    );
    const row = departures[0];
    const departedAt = row?.departed_at instanceof Date ? row.departed_at.toISOString() : String(row?.departed_at ?? "");
    const left = leaves[0]?.left_at;
    return dayStepFromFacts({
      now,
      notionDepartedAt,
      departedAt,
      skipped: (row?.result_text ?? "").includes('"skipped":true'),
      leftAt: left instanceof Date ? left.toISOString() : String(left ?? ""),
    });
  } catch {
    return blank;
  }
}
