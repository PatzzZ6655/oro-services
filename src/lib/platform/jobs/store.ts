import "server-only";
import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { assertShadowBranch, platformDatabaseDecision } from "@/lib/platform/automations/types";
import { applyFollowFlags } from "@/lib/platform-jobs/follow-up";
import { loadFollowFlags } from "@/lib/platform/feedback/job-status";
import { applyStoredJobs, importUneditedJobs, loadEditedJobs } from "@/lib/platform/jobs/shadow-record";
import type { SampleJob } from "@/lib/platform-jobs/sample";

async function openTestQuery(): Promise<{ query: Query; branch: string } | { note: string }> {
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  const decision = platformDatabaseDecision(url);
  if (decision === "missing") return { note: "The test database is not connected. This is a preview only." };
  if (decision === "refused") return { note: "Refusing the production database. This is a preview only." };
  const sql = neon(databaseConnectionString(url));
  const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
  const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
  return { query, branch: found[0]?.branch ?? "" };
}

/** A short line for the invoices page and the jobs board. */
export async function platformConnectionNote(): Promise<string> {
  try {
    const opened = await openTestQuery();
    if ("note" in opened) return opened.note;
    assertShadowBranch(opened.branch);
    return "The test database is connected.";
  } catch {
    return "The test database is not connected. This is a preview only.";
  }
}

export async function latestParallelSummary(): Promise<{ summary: string; detail: string } | null> {
  try {
    const opened = await openTestQuery();
    if ("note" in opened) return null;
    const rows = await opened.query<{ summary: string; detail: string }>(
      `SELECT summary, detail FROM platform.parallel_reports ORDER BY at DESC LIMIT 1`,
    );
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

/** Imports Notion once, then lets edited platform rows win. Notion is not written. */
export async function prepareJobBoard(jobs: readonly SampleJob[]): Promise<{ jobs: SampleJob[]; note: string }> {
  try {
    const opened = await openTestQuery();
    if ("note" in opened) return { jobs: [...jobs], note: opened.note };
    assertShadowBranch(opened.branch);
    const imported = await importUneditedJobs(jobs, opened.query, opened.branch);
    if (!imported.ok) return { jobs: [...jobs], note: imported.reason };
    const stored = await loadEditedJobs(opened.query);
    const flags = await loadFollowFlags(opened.query);
    const times = await opened.query<{
      id: string;
      key_collect_date: string | null;
      key_collect_time: string | null;
      key_return_date: string | null;
      key_return_time: string | null;
      waiting_follow_date: string | null;
      waiting_follow_time: string | null;
    }>(
      `SELECT notion_id AS id, key_collect_date, key_collect_time, key_return_date, key_return_time, waiting_follow_date, waiting_follow_time
       FROM platform.jobs
       WHERE coalesce(notion_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(notion_id, '') NOT LIKE 'stage2cd-%-emoro' AND coalesce(notion_id, '') NOT LIKE 'stage2cd-%-emporo'`,
    ).catch(() => []);
    const clocks = new Map(times.map((row) => [row.id, row]));
    return {
      jobs: applyFollowFlags(applyStoredJobs(jobs, stored), flags).map((job) => {
        const clock = clocks.get(job.id);
        return clock
          ? {
            ...job,
            keyCollectDate: clock.key_collect_date ?? "",
            keyCollectTime: clock.key_collect_time ?? "",
            keyReturnDate: clock.key_return_date ?? "",
            keyReturnTime: clock.key_return_time ?? "",
            waitingDate: clock.waiting_follow_date ?? "",
            waitingTime: clock.waiting_follow_time ?? "",
          }
          : job;
      }),
      note: `The test database is connected. ${imported.reason}`,
    };
  } catch {
    return { jobs: [...jobs], note: "The test database did not save this import. This is a preview only." };
  }
}
