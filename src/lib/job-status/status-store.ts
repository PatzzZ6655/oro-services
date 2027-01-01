import "server-only";
import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";

import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { assertShadowBranch, platformDatabaseDecision, testBranchId } from "@/lib/platform/automations/types";
import type { PlannedStatus } from "@/lib/job-status/edit";

const ensureSql = `CREATE TABLE IF NOT EXISTS platform.status_edits (
  id text PRIMARY KEY,
  job_id text NOT NULL,
  business text NOT NULL,
  actor text NOT NULL,
  from_status text NOT NULL,
  to_status text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
)`;

async function openTestQuery(): Promise<{ ok: true; query: Query; branch: string } | { ok: false; message: string }> {
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  const decision = platformDatabaseDecision(url);
  if (decision === "missing") return { ok: false, message: "The test database is not connected." };
  if (decision === "refused") return { ok: false, message: "Refusing the production database." };
  const sql = neon(databaseConnectionString(url));
  const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
  const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
  const branch = found[0]?.branch ?? "";
  try {
    assertShadowBranch(branch);
  } catch {
    return { ok: false, message: "Status edits only use the platform test branch." };
  }
  if (branch !== testBranchId) return { ok: false, message: "Status edits only use the platform test branch." };
  return { ok: true, query, branch };
}

export async function statusDatabaseReady(): Promise<{ ok: true } | { ok: false; message: string }> {
  const opened = await openTestQuery();
  if (!opened.ok) return opened;
  return { ok: true };
}

/** Notion has already accepted the status. This only updates the test branch. */
export async function savePlatformStatus(change: PlannedStatus, actor: string): Promise<{ ok: boolean; message: string }> {
  const opened = await openTestQuery();
  if (!opened.ok) return opened;
  if(!await runtimeSchemaVerified(opened.query,"status"))await opened.query(ensureSql);
  await opened.query(
    `UPDATE platform.jobs
     SET status = $2, status_raw = $2, status_main = $3, status_sub = $4
     WHERE replace(notion_id, '-', '') = replace($1, '-', '')`,
    [change.jobId, change.label, change.main, change.sub],
  );
  await opened.query(
    `INSERT INTO platform.status_edits (id, job_id, business, actor, from_status, to_status)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [crypto.randomUUID(), change.jobId.replace(/-/g, ""), change.business, actor.slice(0, 200), change.from.slice(0, 200), change.label],
  );
  return { ok: true, message: "Status saved." };
}

/** The latest hand save on the test copy. Real jobs have no row here. */
export async function latestHandStatus(jobId: string): Promise<{ from: string; to: string } | null> {
  const opened = await openTestQuery();
  if (!opened.ok) return null;
  if(!await runtimeSchemaVerified(opened.query,"status"))await opened.query(ensureSql);
  const rows = await opened.query<{ from_status: string | null; to_status: string | null }>(
    `SELECT from_status, to_status FROM platform.status_edits
     WHERE replace(job_id, '-', '') = replace($1, '-', '')
     ORDER BY at DESC LIMIT 1`,
    [jobId],
  );
  const row = rows[0];
  if (!row?.to_status?.trim()) return null;
  return { from: row.from_status ?? "", to: row.to_status };
}
