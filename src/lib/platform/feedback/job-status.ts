import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import type { Query } from "@/lib/jobs/queries";
import { productionBranchId, assertShadowBranch } from "@/lib/platform/automations/types";
import type { FeedbackBusiness } from "@/lib/platform/feedback/copy";
import { createdAtForOwnJob } from "@/lib/platform/jobs/created-at";

const columnSql = [
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS needs_follow_up boolean NOT NULL DEFAULT false`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS follow_email_state text`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS address text`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS follow_alert_at timestamptz`,
  `CREATE TABLE IF NOT EXISTS platform.telegram_callbacks (
     id text PRIMARY KEY,
     job_id text NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
];

export async function ensureFollowColumns(query: Query): Promise<void> {
  if(await runtimeSchemaVerified(query,"followUp"))return;
  for (const statement of columnSql) await query(statement);
}

function refused(branchId: string): string {
  if (!branchId) return "The test database is not connected.";
  if (branchId.includes(productionBranchId)) return "Refusing the production database.";
  try {
    assertShadowBranch(branchId);
  } catch {
    return "Shadow runs only use the platform test branch.";
  }
  return "";
}

export type FollowPlan = "preview" | "queued" | "already";

/** Sets the follow-up flag and plans one company reply. The job status column is not written. */
export async function planFollowUp(
  input: { jobId: string; business: FeedbackBusiness; address: string; queued: boolean },
  query: Query | null,
  branchId: string,
): Promise<{ ok: true; plan: FollowPlan } | { ok: false; message: string }> {
  const reason = refused(branchId);
  if (reason || !query) return { ok: false, message: reason || "The test database is not connected." };
  let verifiedCreatedAt: string | null | undefined;
  if (neonOnlyOn()) {
    try { verifiedCreatedAt = await createdAtForOwnJob(input.jobId, "", fetch, { query, business: input.business }); }
    catch { return { ok: false, message: "The job identity could not be verified. No follow-up was planned." }; }
  }
  await ensureFollowColumns(query);
  const found = await query<{ status: string | null; follow_email_state: string | null }>(
    `SELECT status, follow_email_state FROM platform.jobs WHERE notion_id = $1`,
    [input.jobId],
  );
  const state = input.queued ? "queued" : "preview";
  const current = found[0];
  if (!current) {
    await query(
      `INSERT INTO platform.jobs (notion_id, business, title, status, contact_state, keys_returned, rework, needs_follow_up, follow_email_state, address, notion_created_at)
       VALUES ($1, $2, $3, '', 'has_contact', false, false, true, $4, $5, $6::timestamptz)`,
      [input.jobId, input.business, input.address.slice(0, 160) || "Job", state, input.address.slice(0, 160), verifiedCreatedAt !== undefined ? verifiedCreatedAt : await createdAtForOwnJob(input.jobId)],
    );
    return { ok: true, plan: state };
  }
  const already = Boolean(current.follow_email_state?.trim());
  await query(
    `UPDATE platform.jobs SET
       needs_follow_up = true,
       follow_email_state = COALESCE(NULLIF(follow_email_state, ''), $2),
       address = CASE WHEN address IS NULL OR address = '' THEN $3 ELSE address END,
       notion_created_at = COALESCE(notion_created_at, $4::timestamptz)
     WHERE notion_id = $1`,
    [input.jobId, state, input.address.slice(0, 160), verifiedCreatedAt !== undefined ? verifiedCreatedAt : await createdAtForOwnJob(input.jobId)],
  );
  return { ok: true, plan: already ? "already" : state };
}

/** Clears the follow-up flag. The job status is left as it is. */
export async function restoreFollowUp(jobId: string, query: Query | null, branchId: string): Promise<{ ok: boolean; message: string }> {
  const reason = refused(branchId);
  if (reason || !query) return { ok: false, message: reason || "The test database is not connected." };
  await ensureFollowColumns(query);
  await query(`UPDATE platform.jobs SET needs_follow_up = false WHERE notion_id = $1`, [jobId]);
  return { ok: true, message: "Cleared the follow-up flag on the test branch." };
}

export async function loadFollowFlags(query: Query): Promise<string[]> {
  if(!await runtimeSchemaVerified(query,"followUp"))await query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS needs_follow_up boolean NOT NULL DEFAULT false`);
  const rows = await query<{ id: string }>(`SELECT notion_id AS id FROM platform.jobs WHERE needs_follow_up = true`);
  return rows.map((row) => row.id);
}
