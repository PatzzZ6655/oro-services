import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { dismissalKey, type MuteClaim } from "@/lib/platform/aftercare/mute";

export async function ensureDismissals(query: Query): Promise<void> {
  if(await runtimeSchemaVerified(query,"dismiss"))return;
  const source = readFileSync(join(process.cwd(), "db/migrations/041_missed_step_dismiss.sql"), "utf8");
  for (const statement of sqlStatements(source)) {
    if (statement.trim()) await query(statement);
  }
}

export async function loadDismissedKeys(query: Query): Promise<Set<string>> {
  const rows = await query<{ job_id?: string; kind?: string; occurrence?: string }>(
    `SELECT job_id, kind, occurrence FROM platform.missed_step_dismissals`,
  );
  return new Set(rows.flatMap((row) => (row.job_id && row.kind && typeof row.occurrence === "string" ? [dismissalKey(row.job_id, row.kind, row.occurrence)] : [])));
}

export async function reminderDismissed(query: Query, claim: MuteClaim): Promise<boolean> {
  const rows = await query<{ job_id?: string }>(
    `SELECT job_id FROM platform.missed_step_dismissals
     WHERE replace(job_id, '-', '') = replace($1, '-', '') AND kind = $2 AND occurrence = $3
     LIMIT 1`,
    [claim.jobId, claim.kind, claim.occurrence],
  );
  return rows.some((row) => Boolean(row.job_id));
}

export async function dismissReminder(query: Query, claim: MuteClaim): Promise<void> {
  await query(
    `INSERT INTO platform.missed_step_dismissals (job_id, kind, occurrence)
     VALUES ($1, $2, $3)
     ON CONFLICT DO NOTHING`,
    [claim.jobId, claim.kind, claim.occurrence],
  );
}

export async function restoreReminder(query: Query, claim: MuteClaim): Promise<void> {
  await query(
    `DELETE FROM platform.missed_step_dismissals
     WHERE replace(job_id, '-', '') = replace($1, '-', '') AND kind = $2 AND occurrence = $3`,
    [claim.jobId, claim.kind, claim.occurrence],
  );
}
