import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import {openN2Runtime,assertN2LegacyJobAction} from "@/lib/platform/cutover/n2-runtime";
import type { Query } from "@/lib/jobs/queries";
import { cleanJobId } from "@/lib/jobs-app/webhooks";
import { ownDatabaseLocalId } from "@/lib/jobs-app/next-step";
import type { Business } from "@/lib/jobs-app/types";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { mappedNotionId } from "@/lib/platform/cutover/backup";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { neonOwnsJob } from "@/lib/platform/cutover/source";
import { loadNeonJobMeta } from "@/lib/platform/cutover/neon-jobs";
import { readNotionCreatedAt } from "@/lib/platform/jobs/created-at";

const notionVersion = "2025-09-03";

export type JobDeleteResult =
  | { ok: true; jobId: string; neon: boolean; notion: boolean; message: string }
  | { ok: false; status: number; message: string };

function sameId(value: string): string {
  return value.replace(/-/g, "").toLowerCase();
}

function idForms(value: string): [string, string] {
  const compact = sameId(value);
  if (compact.length === 32) {
    return [value, `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`];
  }
  return [value, compact];
}

/** Same Neon copy the desktop list reads. Production stays closed. */
export async function openJobDeleteQuery(): Promise<Query | null> {
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return null;
  if (opened.branch === productionBranchId || opened.branch.includes(productionBranchId)) return null;
  if (opened.branch && opened.branch !== testBranchId && !opened.branch.includes(testBranchId)) return null;
  return opened.query;
}

async function neonJobRow(query: Query, jobId: string): Promise<{ notionId: string; createdAt: string; native: boolean; inactive: boolean; business: string } | null> {
  if(!await runtimeSchemaVerified(query,"jobDelete")){
    await query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`).catch(() => undefined);
    await query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS native_source text`).catch(() => undefined);
  }
  const forms = idForms(jobId);
  const rows = await query<{ notion_id: string; notion_created_at: string | Date | null; native_source: string | null; inactive: boolean | null; business: string }>(
    `SELECT notion_id, notion_created_at, native_source, inactive, business
     FROM platform.jobs
     WHERE notion_id = $1 OR notion_id = $2
     LIMIT 1`,
    [forms[0], forms[1]],
  ).catch(() => []);
  const row = rows[0];
  if (!row) return null;
  const created = row.notion_created_at instanceof Date ? row.notion_created_at.toISOString() : (row.notion_created_at ?? "");
  return {
    notionId: row.notion_id,
    createdAt: created,
    native: row.native_source === "native",
    inactive: row.inactive === true,
    business: row.business,
  };
}

async function markNeonJobInactive(query: Query, business: Business, jobId: string): Promise<boolean> {
  if(!await runtimeSchemaVerified(query,"jobDelete"))await query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean NOT NULL DEFAULT false`).catch(() => undefined);
  const forms = idForms(jobId);
  const rows = await query<{ notion_id: string }>(
    `UPDATE platform.jobs
     SET inactive = true, edited_at = now()
     WHERE business = $1 AND (notion_id = $2 OR notion_id = $3)
     RETURNING notion_id`,
    [business, forms[0], forms[1]],
  ).catch(() => []);
  return rows.length > 0;
}

async function notionPageAlreadyGone(pageId: string, fetchImpl: typeof fetch, token: string): Promise<boolean> {
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "GET",
    headers: { authorization: `Bearer ${token}`, "notion-version": notionVersion },
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!response) return false;
  if (response.status === 404) return true;
  if (!response.ok) return false;
  const json = (await response.json().catch(() => null)) as { archived?: unknown; in_trash?: unknown } | null;
  return json?.archived === true || json?.in_trash === true;
}

async function archiveNotionJobPage(pageId: string, fetchImpl: typeof fetch, token: string): Promise<boolean> {
  if (!pageId || !token) return false;
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ archived: true }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (response?.ok) return true;
  return notionPageAlreadyGone(pageId, fetchImpl, token);
}

async function notionPageIdForJob(jobId: string, query: Query | null, native: boolean): Promise<string> {
  if (query) {
    const mapped = await mappedNotionId(query, jobId).catch(() => "");
    if (mapped) return mapped;
  }
  if (native && ownDatabaseLocalId(jobId)) return "";
  return jobId;
}

/**
 * Soft-delete a job from Neon when the row is there, and archive the Notion page
 * when that page is the live record or the post-cutover backup.
 * Quotes and invoices keep their job_id, so the Neon row stays and is marked inactive.
 */
export async function deleteDeskJob(input: {
  business: Business;
  jobId: string;
  confirm: boolean;
  query?: Query | null;
  fetchImpl?: typeof fetch;
  token?: string;
  env?: object;
}): Promise<JobDeleteResult> {
  const jobId = cleanJobId(input.jobId) ?? "";
  if (!jobId) return { ok: false, status: 400, message: "Choose a job." };
  if (input.confirm !== true) return { ok: false, status: 400, message: "Confirm delete first." };

  const env = input.env ?? process.env;
  const fetchImpl = input.fetchImpl ?? fetch;
  const token = (input.token ?? process.env.NOTION_TOKEN ?? "").trim();
  const query = input.query === undefined ? await openJobDeleteQuery() : input.query;
  try{const n2=await openN2Runtime(query,env);if(n2)await assertN2LegacyJobAction(n2,{jobId,business:input.business})}catch{return {ok:false,status:409,message:"This job is under migration review. Nothing was deleted."}}
  const row = query ? await neonJobRow(query, jobId) : null;
  if (row && row.business !== input.business) return { ok: false, status: 404, message: "That job was not found." };

  const onlyNeon = neonOnlyOn(env);
  const copiedAt = (row?.createdAt || (await loadNeonJobMeta(jobId, query).catch(() => null))?.createdAt || "").trim();
  const createdAt = onlyNeon ? copiedAt : (copiedAt || await readNotionCreatedAt(jobId, fetchImpl)).trim();
  const native = row ? row.native : ownDatabaseLocalId(jobId);
  const owned = onlyNeon || native || neonOwnsJob(createdAt, env);
  const pageId = onlyNeon ? "" : await notionPageIdForJob(jobId, query, native);

  if (owned && !query) return { ok: false, status: 503, message: "The job could not be deleted." };

  let neon = false;
  if (query && (row || owned)) {
    const marked = row?.inactive === true ? true : await markNeonJobInactive(query, input.business, jobId);
    if (owned && !marked) return { ok: false, status: 502, message: "The job could not be deleted." };
    neon = marked;
  }

  if (onlyNeon) {
    if (!neon) return { ok: false, status: 502, message: "The job could not be deleted." };
    return { ok: true, jobId, neon, notion: false, message: "Job deleted." };
  }

  let notion = false;
  if (pageId) {
    if (!token) return { ok: false, status: 503, message: "The job could not be deleted." };
    notion = await archiveNotionJobPage(pageId, fetchImpl, token);
    if (!notion) return { ok: false, status: 502, message: "The job could not be deleted." };
  } else if (!owned) {
    return { ok: false, status: 502, message: "The job could not be deleted." };
  }

  if (!neon && !notion) return { ok: false, status: 502, message: "The job could not be deleted." };
  return { ok: true, jobId, neon, notion, message: "Job deleted." };
}
