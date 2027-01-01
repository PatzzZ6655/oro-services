import {neonOnlyOn} from "@/lib/platform/cutover/flags";
import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "@/lib/jobs/queries";
import { isTestJob } from "@/lib/platform/test-job";
import { cleanVisitFor, scheduleTestInbox, type VisitFor } from "@/lib/job-status/visit-for-choice";

export type { VisitFor } from "@/lib/job-status/visit-for-choice";
export { cleanVisitFor, neighbourScheduleEmail, neighbourTenantLine, scheduleTestCopy, scheduleTestInbox } from "@/lib/job-status/visit-for-choice";

/** A test booking may email only the test inbox. A real booking keeps the address it was given. */
export function scheduleMailAllowed(phone: string, to: string): boolean {
  if (!to.includes("@")) return false;
  if (!isTestJob(phone)) return true;
  return to.trim().toLowerCase() === scheduleTestInbox;
}

export type StoredVisitRow = {
  id: string;
  date: string;
  time: string;
  eventId: string;
  audience: VisitFor;
  neighbourEmail: string;
  mentionTenant: boolean;
};

/** Visit ids are a global key. A bare visit-1 belongs to one job only, so every row keeps the job id. */
export function scopedVisitId(jobId: string, id: string): string {
  const job = jobId.trim();
  const value = id.trim() || "visit-1";
  if (!job || value.startsWith(`${job}-`)) return value;
  return `${job}-${value}`;
}

const plainVisitSelect = `SELECT id, visit_date, visit_time, event_id FROM platform.job_visits WHERE job_id = $1 ORDER BY position`;
const visitSelect = `SELECT id, visit_date, visit_time, event_id, audience, neighbour_email, mention_tenant FROM platform.job_visits WHERE job_id = $1 ORDER BY position`;

type VisitQueryRow = {
  id: string;
  visit_date: string | null;
  visit_time: string | null;
  event_id: string | null;
  audience?: string | null;
  neighbour_email?: string | null;
  mention_tenant?: boolean | string | null;
};

function mentioned(value: boolean | string | null | undefined): boolean {
  return value === true || value === "t" || value === "true";
}

function storedVisit(row: VisitQueryRow, columns: boolean): StoredVisitRow | null {
  const date = (row.visit_date ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return {
    id: row.id,
    date,
    time: row.visit_time ?? "",
    eventId: row.event_id ?? "",
    audience: columns ? cleanVisitFor(row.audience) : "tenant",
    neighbourEmail: columns ? (row.neighbour_email ?? "") : "",
    mentionTenant: columns ? mentioned(row.mention_tenant) : false,
  };
}

/** Adds the visit-for columns. A failed alter leaves the old table in place. */
export async function ensureVisitForColumns(query: Query): Promise<boolean> {
  if(await runtimeSchemaVerified(query,"visitFor"))return true;
  try {
    const source = readFileSync(join(process.cwd(), "db/migrations/041_visit_for.sql"), "utf8");
    for (const statement of source.split(";").map((part) => part.trim()).filter(Boolean)) {
      await query(statement);
    }
    return true;
  } catch {
    return false;
  }
}

/** Every dated visit. Missing columns are read as a tenant visit, not dropped. */
export async function loadStoredVisits(query: Query, jobId: string): Promise<{ visits: StoredVisitRow[]; columns: boolean }> {
  const columns = await ensureVisitForColumns(query);
  if (columns) {
    try {
      const listed = await query<VisitQueryRow>(visitSelect, [jobId]);
      return { visits: listed.flatMap((row) => { const visit = storedVisit(row, true); return visit ? [visit] : []; }), columns: true };
    } catch (error) {
      if(neonOnlyOn())throw error;
      /* The alter reported success but the columns are not readable. */
    }
  }
  const listed = await query<VisitQueryRow>(plainVisitSelect, [jobId]);
  return { visits: listed.flatMap((row) => { const visit = storedVisit(row, false); return visit ? [visit] : []; }), columns: false };
}

function visitWrite(jobId: string, visits: readonly StoredVisitRow[], columns: boolean): { text: string; params: unknown[] } {
  const params: unknown[] = [jobId];
  const values: string[] = [];
  for (let index = 0; index < visits.length; index += 1) {
    const visit = visits[index]!;
    const id = scopedVisitId(jobId, visit.id || `visit-${index + 1}`);
    if (columns) {
      const base = params.length;
      params.push(id, index + 1, visit.date, visit.time, visit.eventId, visit.audience, visit.neighbourEmail, visit.mentionTenant);
      values.push(`($${base + 1}, $1, $${base + 2}, $${base + 3}, $${base + 4}, '', $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8})`);
    } else {
      const base = params.length;
      params.push(id, index + 1, visit.date, visit.time, visit.eventId);
      values.push(`($${base + 1}, $1, $${base + 2}, $${base + 3}, $${base + 4}, '', $${base + 5})`);
    }
  }
  const cols = columns
    ? "id, job_id, position, visit_date, visit_time, place, event_id, audience, neighbour_email, mention_tenant"
    : "id, job_id, position, visit_date, visit_time, place, event_id";
  return {
    text: `WITH removed AS (DELETE FROM platform.job_visits WHERE job_id = $1 RETURNING id)
     INSERT INTO platform.job_visits (${cols}) VALUES ${values.join(", ")}`,
    params,
  };
}

/** Replaces the job's visits in one statement. A failed write leaves the existing rows in place. */
export async function replaceStoredVisits(query: Query, jobId: string, visits: readonly StoredVisitRow[], columns: boolean): Promise<void> {
  if (visits.length === 0) {
    await query(`DELETE FROM platform.job_visits WHERE job_id = $1`, [jobId]);
    return;
  }
  const write = visitWrite(jobId, visits, columns);
  await query(write.text, write.params);
}
