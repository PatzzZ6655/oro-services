import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Query } from "@/lib/jobs/queries";
import { isTestJob } from "@/lib/platform/test-job";

export type VisitFor = "tenant" | "neighbour" | "none";

export const scheduleTestInbox = "zhuyubskl@gmail.com";

export function cleanVisitFor(value: unknown): VisitFor {
  return value === "neighbour" || value === "none" ? value : "tenant";
}

/** A test booking may email only the test inbox. A real booking keeps the address it was given. */
export function scheduleMailAllowed(phone: string, to: string): boolean {
  if (!to.includes("@")) return false;
  if (!isTestJob(phone)) return true;
  return to.trim().toLowerCase() === scheduleTestInbox;
}

/** One soft sentence. Empty when the tenant's name was not stored. */
export function neighbourTenantLine(tenantName: string): string {
  const name = tenantName.trim().split(/\s+/)[0] ?? "";
  if (!name || name.toLowerCase() === "there") return "";
  return `${name} at the property knows about this visit.`;
}

export function neighbourScheduleEmail(input: {
  address: string;
  when: string;
  tenantName: string;
  mention: boolean;
  brand: string;
  cancelled: boolean;
}): string {
  const place = input.address.trim() || "the property";
  const when = input.when.trim() || "the arranged time";
  const brand = input.brand.trim() || "ORO";
  const lead = input.cancelled
    ? `Just letting you know we've cancelled the visit at ${place} on ${when}.`
    : `We've booked a visit at ${place} for ${when}.`;
  const mention = input.mention ? neighbourTenantLine(input.tenantName) : "";
  return [
    "Hi there,",
    "",
    lead,
    mention,
    "",
    "Kind regards,",
    brand,
  ].filter((line, index, all) => line !== "" || all[index - 1] !== "").join("\n");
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

const plainVisitSelect = `SELECT id, visit_date, visit_time, event_id FROM platform.job_visits WHERE job_id = $1 ORDER BY position`;
const visitSelect = `SELECT id, visit_date, visit_time, event_id, audience, neighbour_email, mention_tenant FROM platform.job_visits WHERE job_id = $1 ORDER BY position`;
const plainVisitInsert = `INSERT INTO platform.job_visits (id, job_id, position, visit_date, visit_time, place, event_id) VALUES ($1, $2, $3, $4, $5, '', $6)`;
const visitInsert = `INSERT INTO platform.job_visits (id, job_id, position, visit_date, visit_time, place, event_id, audience, neighbour_email, mention_tenant) VALUES ($1, $2, $3, $4, $5, '', $6, $7, $8, $9)`;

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
    } catch {
      /* The alter reported success but the columns are not readable. */
    }
  }
  try {
    const listed = await query<VisitQueryRow>(plainVisitSelect, [jobId]);
    return { visits: listed.flatMap((row) => { const visit = storedVisit(row, false); return visit ? [visit] : []; }), columns: false };
  } catch {
    return { visits: [], columns: false };
  }
}

async function writePlainVisits(query: Query, jobId: string, visits: readonly StoredVisitRow[]): Promise<void> {
  for (let index = 0; index < visits.length; index += 1) {
    const visit = visits[index]!;
    await query(plainVisitInsert, [visit.id || `visit-${index + 1}`, jobId, index + 1, visit.date, visit.time, visit.eventId]);
  }
}

/** Replaces the job's visits. A failed column write is rewritten as ordinary tenant rows, including every later visit. */
export async function replaceStoredVisits(query: Query, jobId: string, visits: readonly StoredVisitRow[], columns: boolean): Promise<void> {
  await query(`DELETE FROM platform.job_visits WHERE job_id = $1`, [jobId]);
  if (!columns) {
    await writePlainVisits(query, jobId, visits);
    return;
  }
  try {
    for (let index = 0; index < visits.length; index += 1) {
      const visit = visits[index]!;
      await query(visitInsert, [visit.id || `visit-${index + 1}`, jobId, index + 1, visit.date, visit.time, visit.eventId, visit.audience, visit.neighbourEmail, visit.mentionTenant]);
    }
  } catch {
    await query(`DELETE FROM platform.job_visits WHERE job_id = $1`, [jobId]).catch(() => []);
    await writePlainVisits(query, jobId, visits);
  }
}
