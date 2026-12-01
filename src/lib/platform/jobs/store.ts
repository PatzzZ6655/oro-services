import "server-only";
import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { productionBranchId } from "@/lib/platform/automations/types";
import { applyStoredJobs, importUneditedJobs, loadEditedJobs } from "@/lib/platform/jobs/shadow-record";
import type { SampleJob } from "@/lib/platform-jobs/sample";

/** Imports Notion once, then lets edited platform rows win. Notion is not written. */
export async function prepareJobBoard(jobs: readonly SampleJob[]): Promise<{ jobs: SampleJob[]; note: string }> {
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (!url) return { jobs: [...jobs], note: "The test database is not connected. This is a preview only." };
  if (url.includes(productionBranchId)) return { jobs: [...jobs], note: "Refusing the production database. This is a preview only." };
  try {
    const sql = neon(databaseConnectionString(url));
    const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
    const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
    const imported = await importUneditedJobs(jobs, query, found[0]?.branch ?? "");
    if (!imported.ok) return { jobs: [...jobs], note: imported.reason };
    const stored = await loadEditedJobs(query);
    return { jobs: applyStoredJobs(jobs, stored), note: imported.reason };
  } catch {
    return { jobs: [...jobs], note: "The test database did not save this import. This is a preview only." };
  }
}
