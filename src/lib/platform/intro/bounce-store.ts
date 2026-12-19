import type { Query } from "@/lib/jobs/queries";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { ensureMuteSchema } from "@/lib/platform/contacts/mute-store";
import { muteEmailKey, muteJobKey } from "@/lib/platform/contacts/mute";

export type IntroBounce = {
  jobId: string;
  business: string;
  recipient: string;
  statusCode: string;
  detail: string;
  bouncedAt: string;
  alertedAt: string;
};

async function openBounceQuery(): Promise<Query | null> {
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return null;
  if (opened.branch === productionBranchId || opened.branch.includes(productionBranchId)) return null;
  if (opened.branch && opened.branch !== testBranchId && !opened.branch.includes(testBranchId)) return null;
  await ensureMuteSchema(opened.query);
  return opened.query;
}

function asBounce(row: {
  job_id: string;
  business: string | null;
  recipient: string | null;
  status_code: string | null;
  detail: string | null;
  bounced_at: Date | string | null;
  alerted_at: Date | string | null;
  cleared_at: Date | string | null;
}): IntroBounce | null {
  if (row.cleared_at) return null;
  return {
    jobId: row.job_id,
    business: row.business ?? "",
    recipient: row.recipient ?? "",
    statusCode: row.status_code ?? "",
    detail: row.detail ?? "",
    bouncedAt: row.bounced_at ? new Date(row.bounced_at).toISOString() : "",
    alertedAt: row.alerted_at ? new Date(row.alerted_at).toISOString() : "",
  };
}

export async function loadIntroBounce(jobId: string, query?: Query): Promise<IntroBounce | null> {
  const key = muteJobKey(jobId);
  if (!key) return null;
  const db = query ?? await openBounceQuery();
  if (!db) return null;
  const rows = await db<{
    job_id: string;
    business: string | null;
    recipient: string | null;
    status_code: string | null;
    detail: string | null;
    bounced_at: Date | string | null;
    alerted_at: Date | string | null;
    cleared_at: Date | string | null;
  }>(
    `SELECT job_id, business, recipient, status_code, detail, bounced_at, alerted_at, cleared_at
     FROM platform.intro_bounces WHERE job_id = $1`,
    [key],
  ).catch(() => []);
  return rows[0] ? asBounce(rows[0]) : null;
}

export async function loadIntroBounces(jobIds: readonly string[], query?: Query): Promise<Map<string, IntroBounce>> {
  const keys = [...new Set(jobIds.map(muteJobKey).filter(Boolean))];
  const found = new Map<string, IntroBounce>();
  if (keys.length === 0) return found;
  const db = query ?? await openBounceQuery();
  if (!db) return found;
  const rows = await db<{
    job_id: string;
    business: string | null;
    recipient: string | null;
    status_code: string | null;
    detail: string | null;
    bounced_at: Date | string | null;
    alerted_at: Date | string | null;
    cleared_at: Date | string | null;
  }>(
    `SELECT job_id, business, recipient, status_code, detail, bounced_at, alerted_at, cleared_at
     FROM platform.intro_bounces WHERE job_id = ANY($1::text[]) AND cleared_at IS NULL`,
    [keys],
  ).catch(() => []);
  for (const row of rows) {
    const bounce = asBounce(row);
    if (bounce) found.set(row.job_id, bounce);
  }
  return found;
}

export async function recordIntroBounce(input: {
  jobId: string;
  business: string;
  recipient: string;
  statusCode: string;
  detail: string;
  query?: Query;
}): Promise<IntroBounce | null> {
  const key = muteJobKey(input.jobId);
  const recipient = muteEmailKey(input.recipient);
  if (!key || !recipient) return null;
  const db = input.query ?? await openBounceQuery();
  if (!db) return null;
  await db(
    `INSERT INTO platform.intro_bounces (job_id, business, recipient, status_code, detail, bounced_at, alerted_at, cleared_at)
     VALUES ($1, $2, $3, $4, $5, now(), NULL, NULL)
     ON CONFLICT (job_id) DO UPDATE SET
       business = EXCLUDED.business,
       recipient = EXCLUDED.recipient,
       status_code = EXCLUDED.status_code,
       detail = EXCLUDED.detail,
       bounced_at = now(),
       cleared_at = NULL`,
    [key, input.business, recipient, input.statusCode, input.detail],
  );
  return loadIntroBounce(key, db);
}

export async function markBounceAlerted(jobId: string, query?: Query): Promise<void> {
  const key = muteJobKey(jobId);
  const db = query ?? await openBounceQuery();
  if (!key || !db) return;
  await db(`UPDATE platform.intro_bounces SET alerted_at = now() WHERE job_id = $1 AND cleared_at IS NULL`, [key]);
}

export async function clearIntroBounce(jobId: string, query?: Query): Promise<void> {
  const key = muteJobKey(jobId);
  const db = query ?? await openBounceQuery();
  if (!key || !db) return;
  await db(`UPDATE platform.intro_bounces SET cleared_at = now() WHERE job_id = $1 AND cleared_at IS NULL`, [key]);
}
