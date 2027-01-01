import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import type { Query } from "@/lib/jobs/queries";
import type { TodayJob } from "@/lib/jobs-app/types";
import { assertShadowBranch, testBranchId } from "@/lib/platform/automations/types";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";

export type TodayDiffKind = "only-native" | "only-make" | "status" | "time" | "fallback" | "shadow-failed";

export type TodayDiff = {
  kind: TodayDiffKind;
  business: string;
  jobId: string;
  address: string;
  nativeValue: string;
  makeValue: string;
};

export type TodayDiffRow = TodayDiff & { day: string; at: string };

const ensureSql = `CREATE TABLE IF NOT EXISTS platform.today_diffs (
  id text PRIMARY KEY,
  day date NOT NULL,
  kind text NOT NULL,
  business text NOT NULL DEFAULT '',
  job_id text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  native_value text NOT NULL DEFAULT '',
  make_value text NOT NULL DEFAULT '',
  at timestamptz NOT NULL DEFAULT now()
)`;

function compact(id: string): string {
  return id.replace(/-/g, "").toLowerCase();
}

function key(job: TodayJob): string {
  return `${job.business}:${compact(job.jobId)}`;
}

/** The minute both lists agree on. A timezone suffix does not count as a change. */
export function scheduledMinute(value: string): string {
  const text = value.trim();
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(text);
  return match ? `${match[1]}T${match[2]}` : text;
}

/** Jobs on one list only, plus status or start-time differences for a shared id. Nothing is sent. */
export function todayDiffs(nativeJobs: readonly TodayJob[], makeJobs: readonly TodayJob[]): TodayDiff[] {
  const nativeById = new Map(nativeJobs.map((job) => [key(job), job]));
  const makeById = new Map(makeJobs.map((job) => [key(job), job]));
  const diffs: TodayDiff[] = [];
  for (const [id, job] of nativeById) {
    const other = makeById.get(id);
    if (!other) {
      diffs.push({ kind: "only-native", business: job.business, jobId: job.jobId, address: job.address, nativeValue: job.status, makeValue: "" });
      continue;
    }
    if (job.status.trim() !== other.status.trim()) {
      diffs.push({ kind: "status", business: job.business, jobId: job.jobId, address: job.address || other.address, nativeValue: job.status, makeValue: other.status });
    }
    if (scheduledMinute(job.scheduled) !== scheduledMinute(other.scheduled)) {
      diffs.push({ kind: "time", business: job.business, jobId: job.jobId, address: job.address || other.address, nativeValue: job.scheduled, makeValue: other.scheduled });
    }
  }
  for (const [id, job] of makeById) {
    if (nativeById.has(id)) continue;
    diffs.push({ kind: "only-make", business: job.business, jobId: job.jobId, address: job.address, nativeValue: "", makeValue: job.status });
  }
  return diffs;
}

/** Writes the rows on the copy branch and prints them. A missing database still prints the log. */
export async function saveTodayDiffs(day: string, diffs: readonly TodayDiff[], query?: Query | null, branch = ""): Promise<void> {
  console.info(JSON.stringify({ todayDiff: day, count: diffs.length, diffs }));
  if (diffs.length === 0) return;
  let opened: { query: Query; branch: string } | null = null;
  if (query) opened = { query, branch: branch || testBranchId };
  else opened = await openBillingQuery().catch(() => null);
  if (!opened) return;
  try {
    assertShadowBranch(opened.branch);
  } catch {
    return;
  }
  if(!await runtimeSchemaVerified(opened.query,"todayDiff"))await opened.query(ensureSql);
  for (const diff of diffs) {
    await opened.query(
      `INSERT INTO platform.today_diffs (id, day, kind, business, job_id, address, native_value, make_value)
       VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7)`,
      [day, diff.kind, diff.business, diff.jobId, diff.address, diff.nativeValue, diff.makeValue],
    );
  }
}

export function diffFailureText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "The difference log could not be read.";
}

/** Creates the log table when it is missing, then reads. The last few Melbourne days, newest first. */
export async function listTodayDiffs(query: Query, days: number): Promise<TodayDiffRow[]> {
  if(!await runtimeSchemaVerified(query,"todayDiff"))await query(ensureSql);
  const span = Math.min(31, Math.max(1, Math.floor(days) || 7));
  const rows = await query<{ day: string | Date; kind: string; business: string; job_id: string; address: string; native_value: string; make_value: string; at: string | Date }>(
    `SELECT day::text AS day, kind, business, job_id, address, native_value, make_value, at
     FROM platform.today_diffs
     WHERE day >= (CURRENT_DATE - $1::int)
     ORDER BY at DESC
     LIMIT 500`,
    [span],
  );
  return rows.map((row) => ({
    day: String(row.day).slice(0, 10),
    kind: row.kind as TodayDiffKind,
    business: row.business,
    jobId: row.job_id,
    address: row.address,
    nativeValue: row.native_value,
    makeValue: row.make_value,
    at: row.at instanceof Date ? row.at.toISOString() : String(row.at),
  }));
}
