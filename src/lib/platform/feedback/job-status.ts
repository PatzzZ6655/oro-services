import type { Query } from "@/lib/jobs/queries";
import { productionBranchId, assertShadowBranch } from "@/lib/platform/automations/types";
import { followUpStatus } from "@/lib/platform-jobs/follow-up";
import type { FeedbackBusiness } from "@/lib/platform/feedback/copy";

const columnSql = [
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS status_before_follow_up text`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS follow_email_state text`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS address text`,
  `ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS edited_at timestamptz`,
];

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

/** Sets 需要跟进 and plans one company reply. A later low score does not plan a second email. */
export async function planFollowUp(
  input: { jobId: string; business: FeedbackBusiness; address: string; queued: boolean },
  query: Query | null,
  branchId: string,
): Promise<{ ok: true; plan: FollowPlan } | { ok: false; message: string }> {
  const reason = refused(branchId);
  if (reason || !query) return { ok: false, message: reason || "The test database is not connected." };
  for (const statement of columnSql) await query(statement);
  const found = await query<{ status: string | null; follow_email_state: string | null }>(
    `SELECT status, follow_email_state FROM platform.jobs WHERE notion_id = $1`,
    [input.jobId],
  );
  const state = input.queued ? "queued" : "preview";
  const current = found[0];
  if (!current) {
    await query(
      `INSERT INTO platform.jobs (notion_id, business, title, status, contact_state, keys_returned, rework, status_before_follow_up, follow_email_state, address, edited_at)
       VALUES ($1, $2, $3, $4, 'has_contact', false, false, '', $5, $6, now())`,
      [input.jobId, input.business, input.address.slice(0, 160) || "Job", followUpStatus, state, input.address.slice(0, 160)],
    );
    return { ok: true, plan: state };
  }
  const already = Boolean(current.follow_email_state?.trim());
  await query(
    `UPDATE platform.jobs SET
       status_before_follow_up = CASE WHEN status IS DISTINCT FROM $2 THEN COALESCE(status, '') ELSE status_before_follow_up END,
       status = $2,
       follow_email_state = COALESCE(NULLIF(follow_email_state, ''), $3),
       address = CASE WHEN address IS NULL OR address = '' THEN $4 ELSE address END,
       edited_at = now()
     WHERE notion_id = $1`,
    [input.jobId, followUpStatus, state, input.address.slice(0, 160)],
  );
  return { ok: true, plan: already ? "already" : state };
}

/** Puts the stored status back. Notion is not written. */
export async function restoreFollowUp(jobId: string, query: Query | null, branchId: string): Promise<{ ok: boolean; message: string }> {
  const reason = refused(branchId);
  if (reason || !query) return { ok: false, message: reason || "The test database is not connected." };
  for (const statement of columnSql) await query(statement);
  await query(
    `UPDATE platform.jobs SET
       status = CASE WHEN COALESCE(status_before_follow_up, '') = '' THEN status ELSE status_before_follow_up END,
       edited_at = CASE WHEN COALESCE(status_before_follow_up, '') = '' THEN NULL ELSE now() END,
       status_before_follow_up = NULL
     WHERE notion_id = $1 AND status = $2`,
    [jobId, followUpStatus],
  );
  return { ok: true, message: "Restored the previous status on the test branch." };
}
