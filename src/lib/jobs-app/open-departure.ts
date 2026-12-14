import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import type { Business } from "@/lib/jobs-app/types";
import { plainJobId, visitDepartedToday, type ActiveVisit } from "@/lib/jobs-app/visit";

export type OpenDeparture = ActiveVisit;

type DepartureRow = {
  job_id: string;
  departed_at: Date | string;
  business: string | null;
  title: string | null;
  address: string | null;
  result_text: string | null;
};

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

function stamp(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  return String(value ?? "");
}

function noted(text: string): { business: string; title: string; address: string } {
  try {
    const parsed = JSON.parse(text) as { business?: unknown; jobTitle?: unknown; title?: unknown; address?: unknown };
    return {
      business: typeof parsed.business === "string" ? parsed.business : "",
      title: typeof parsed.jobTitle === "string" ? parsed.jobTitle : typeof parsed.title === "string" ? parsed.title : "",
      address: typeof parsed.address === "string" ? parsed.address : "",
    };
  } catch {
    return { business: "", title: "", address: "" };
  }
}

export function departureFromRow(row: DepartureRow): OpenDeparture | null {
  const extra = noted(row.result_text ?? "");
  const business = row.business === "emporo" || extra.business === "emporo" ? "emporo" : row.business === "emoro" || extra.business === "emoro" ? "emoro" : "";
  if (!business || !row.job_id) return null;
  const address = (row.address || extra.address || "").trim();
  const title = (row.title || extra.title || address || "Job").trim();
  return {
    business,
    jobId: row.job_id,
    title: title.slice(0, 200),
    address: address.slice(0, 300),
    departedAt: stamp(row.departed_at),
  };
}

/** The newest open departure for one job, or today's newest when no job is named. */
export function pickOpenDeparture(rows: readonly OpenDeparture[], input: { jobId?: string; business?: string; now?: Date } = {}): OpenDeparture | null {
  const jobId = plainJobId(input.jobId ?? "");
  const business = input.business === "emoro" || input.business === "emporo" ? input.business : "";
  const now = input.now ?? new Date();
  const matched = rows.filter((row) => {
    if (jobId && plainJobId(row.jobId) !== jobId) return false;
    if (business && row.business !== business) return false;
    if (!jobId && !visitDepartedToday(row.departedAt, now)) return false;
    return true;
  });
  matched.sort((left, right) => Date.parse(right.departedAt) - Date.parse(left.departedAt));
  return matched[0] ?? null;
}

export function leaveNeedsServerVisit(visit: { jobId: string } | null, requestedJob: string): boolean {
  if (!visit) return true;
  const requested = plainJobId(requestedJob);
  return Boolean(requested) && plainJobId(visit.jobId) !== requested;
}

async function copyQuery(): Promise<Query | null> {
  const opened = await openBillingQuery();
  if (!opened || opened.branch === productionBranchId || opened.branch !== testBranchId) return null;
  for (const file of ["029_departures.sql", "030_leaves.sql"]) {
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
