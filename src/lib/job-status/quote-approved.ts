import {openN2AutomationGuard,reportN2AutomationHolds} from "@/lib/platform/cutover/n2-automation";
import {neonOnlyOn} from "@/lib/platform/cutover/flags";
import { notionPageId, notionStatusBody } from "@/lib/job-status/edit";
import { insertChase, newChaseId } from "@/lib/job-status/chase";
import { mapStatus } from "@/lib/job-status/map";
import { logSkippedNotTest, passesTestJobGate } from "@/lib/platform/test-job";
import { platformSources } from "@/lib/platform/catalog";
import { notionId, rollupText } from "@/lib/platform/fields";
import type { Business } from "@/lib/jobs-app/types";
import type { Query } from "@/lib/jobs/queries";

/**
 * Make quote-approved movers write this exact status:
 * 6086235 Emoro, 7885523 Emporo. Those scenarios are not changed here.
 * Invoice sent, payment received, Overdued, Complete, and Leave stay with Make.
 */
export const quoteApprovedStatus = "Quote (Approved)";
export const quoteApprovedNext = "In Progress (Contacting Tenant)";

const notionVersion = "2025-09-03";

export type ApprovedJob = {
  id: string;
  business: Business;
  status: string;
  address: string;
  phone: string;
  name: string;
};

export type AdvanceResult = {
  advanced: string[];
  repeated: number;
  skipped: number;
  notion: number;
  held?:number;
};

/** Only an exact Quote (Approved) moves. Every other status, including the invoicing ones, stays. */
export function quoteApprovedTransition(status: string): string | null {
  return status.trim() === quoteApprovedStatus ? quoteApprovedNext : null;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function selectName(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const select = (value as { select?: unknown }).select;
  if (!select || typeof select !== "object") return "";
  const name = (select as { name?: unknown }).name;
  return typeof name === "string" ? name.trim() : "";
}

function titleText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const title = (value as { title?: unknown }).title;
  if (!Array.isArray(title)) return "";
  return title
    .map((part) => (part && typeof part === "object" && typeof (part as { plain_text?: unknown }).plain_text === "string" ? (part as { plain_text: string }).plain_text : ""))
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

function pageJob(page: unknown, business: Business): ApprovedJob | null {
  if (!page || typeof page !== "object") return null;
  const row = page as { id?: unknown; properties?: unknown };
  const id = notionId(typeof row.id === "string" ? row.id : "");
  if (!id || !row.properties || typeof row.properties !== "object") return null;
  const properties = row.properties as Record<string, unknown>;
  const status = selectName(properties.Status);
  if (quoteApprovedTransition(status) === null) return null;
  const address = rollupText(properties["Property Address (rollup)"]) || rollupText(properties["Address Rollup"]) || titleText(properties.Job);
  const phone = rollupText(properties["Contact Phone"]);
  return { id, business, status, address, phone, name: titleText(properties.Job) };
}

async function readNotionApproved(token: string, fetchImpl: FetchLike,strict=false): Promise<ApprovedJob[] | null> {
  const jobs: ApprovedJob[] = [];
  try {
    for (const business of ["emoro", "emporo"] as const) {
      let cursor = "";
      for (let page = 0; page < 5; page += 1) {
        const response = await fetchImpl(`https://api.notion.com/v1/data_sources/${platformSources[business].jobs}/query`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
          body: JSON.stringify({
            page_size: 100,
            filter: { property: "Status", select: { equals: quoteApprovedStatus } },
            ...(cursor ? { start_cursor: cursor } : {}),
          }),
          cache: "no-store",
        });
        if (!response.ok){if(strict)throw Error("N2 approved list unavailable");return null}
        const payload = (await response.json().catch(() => null)) as { results?: unknown; has_more?: unknown; next_cursor?: unknown } | null;
        if(strict&&(!Array.isArray(payload?.results)||typeof payload?.has_more!=="boolean"))throw Error("N2 approved list incomplete");
        const results = Array.isArray(payload?.results) ? payload.results : [];
        for (const item of results) {
          const job = pageJob(item, business);
          if (job) jobs.push(job);
        }
        if(payload?.has_more!==true)break;
        if(typeof payload.next_cursor!=="string"||!payload.next_cursor||payload.next_cursor===cursor||page===4){if(strict)throw Error("N2 approved pagination incomplete");break}
        cursor = payload.next_cursor;
      }
    }
    return jobs;
  } catch(e) {
    if(strict)throw e;
    return null;
  }
}

async function platformApproved(query: Query,strict=false): Promise<ApprovedJob[]> {
  const rows = await query<{ notion_id: string; business: string | null; status: string | null; address: string | null }>(
    `SELECT notion_id, business, status, address FROM platform.jobs WHERE status = $1 OR status_raw = $1`,
    [quoteApprovedStatus],
  ).catch(e=>{if(strict)throw e;return []});
  return rows.flatMap((row) => {
    const business = row.business === "emporo" ? "emporo" : row.business === "emoro" ? "emoro" : "";
    if (!business || quoteApprovedTransition(row.status ?? "") === null) return [];
    return [{ id: row.notion_id, business, status: quoteApprovedStatus, address: row.address ?? "", phone: "", name: "" }];
  });
}

async function phonesFor(query: Query, jobId: string, notionPhone: string): Promise<string> {
  const rows = await query<{ phone: string | null }>(`SELECT phone FROM platform.job_tenants WHERE job_id = $1`, [jobId]).catch(() => []);
  return [...rows.map((row) => row.phone ?? ""), notionPhone].filter(Boolean).join(",");
}

async function alreadyLogged(query: Query, jobId: string): Promise<boolean> {
  const rows = await query<{ id: string }>(
    `SELECT id FROM platform.job_edits WHERE job_id = $1 AND action = 'quote-approved' LIMIT 1`,
    [jobId],
  ).catch(() => []);
  return rows.length > 0;
}

async function chaseOpen(query: Query, jobId: string): Promise<boolean> {
  const rows = await query<{ id: string }>(
    `SELECT id FROM platform.tenant_chases WHERE job_id = $1 AND stopped_at IS NULL LIMIT 1`,
    [jobId],
  ).catch(() => []);
  return rows.length > 0;
}

async function writeStatus(query: Query, job: ApprovedJob): Promise<void> {
  const mapped = mapStatus(quoteApprovedNext);
  await query(
    `UPDATE platform.jobs SET status = $2, status_raw = $2, status_main = $3, status_sub = $2 WHERE notion_id = $1`,
    [job.id, quoteApprovedNext, mapped?.main ?? "in_progress"],
  );
}

async function writeApprovedStatus(token: string, fetchImpl: FetchLike, job: ApprovedJob): Promise<boolean> {
  const { neonOwnsJobId, writeOwnedJobPatch } = await import("@/lib/platform/cutover/owned");
  if (await neonOwnsJobId(job.id)) {
    return writeOwnedJobPatch({
      jobId: job.id,
      properties: notionStatusBody(quoteApprovedNext).properties,
      notionPatch: async () => false,
    });
  }
  return writeNotion(token, fetchImpl, job);
}

async function writeNotion(token: string, fetchImpl: FetchLike, job: ApprovedJob): Promise<boolean> {
  const pageId = notionPageId(job.id);
  if (!pageId || !token) return false;
  try {
    const response = await fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
      body: JSON.stringify(notionStatusBody(quoteApprovedNext)),
      cache: "no-store",
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function startChase(query: Query, job: ApprovedJob, phone: string): Promise<void> {
  if (await chaseOpen(query, job.id)) return;
  const row = insertChase({
    id: newChaseId(),
    jobId: job.id,
    step: 1,
    status: quoteApprovedNext,
    phone,
    tenantName: job.name,
    address: job.address,
    brand: job.business === "emporo" ? "Emporo Plumbing" : "Emoro Building",
  });
  await query(row.text, row.params);
}

/**
 * Move Quote (Approved) to In Progress (Contacting Tenant) and start that stage's chase.
 * A second pass does not insert another chase or another log. Nothing is emailed or texted.
 */
export async function advanceApprovedQuotes(input: {
  query: Query;
  env?: object;
  token?: string;
  fixtureHoldCapture?:boolean;
  fetchImpl?: FetchLike;
}): Promise<AdvanceResult> {
  const result: AdvanceResult = { advanced: [], repeated: 0, skipped: 0, notion: 0 };
  const authorityGuard=await openN2AutomationGuard(input.query,input.env,input.fixtureHoldCapture===true,true);
  const token = neonOnlyOn(input.env)?"":input.token?.trim() ?? "";
  const fetchImpl = input.fetchImpl ?? fetch;
  if(authorityGuard&&!token&&!neonOnlyOn(input.env))throw Error("N2 mixed approved source not configured");
  const fromNotion = token ? await readNotionApproved(token, fetchImpl,!!authorityGuard) : null;
  const copied = await platformApproved(input.query,!!authorityGuard);
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  const owned: ApprovedJob[] = [];
  const held=new Set<string>();
  const isHeld=async(job:ApprovedJob)=>{if(await authorityGuard?.(job.id,{flow:"quote-approved",eventIdentity:JSON.stringify([job.id,job.status])})){held.add(job.id.replace(/-/g,"").toLowerCase());return true}return false};
  for (const job of copied) {
    if(await isHeld(job))continue;
    if (await neonOwnsJobId(job.id)) owned.push(job);
  }
  const older = (fromNotion ?? []).filter((job) => !owned.some((item) => item.id.replace(/-/g, "") === job.id.replace(/-/g, "")));
  const jobs = fromNotion ? [...owned, ...older] : copied;
  for (const job of jobs) {
    if(await isHeld(job))continue;
    if (quoteApprovedTransition(job.status) === null) continue;
    const phone = await phonesFor(input.query, job.id, job.phone);
    if (!passesTestJobGate(phone, input.env)) {
      logSkippedNotTest();
      result.skipped += 1;
      continue;
    }
    const logged = await alreadyLogged(input.query, job.id);
    if (logged) {
      await writeStatus(input.query, job);
      await startChase(input.query, job, phone);
      if (await writeApprovedStatus(token, fetchImpl, job)) result.notion += 1;
      result.repeated += 1;
      continue;
    }
    await writeStatus(input.query, job);
    await input.query(
      `INSERT INTO platform.job_edits (id, job_id, business, actor, action, reason, before_text, after_text)
       VALUES ($1, $2, $3, 'platform', 'quote-approved', 'Quote approved', $4, $5)`,
      [newChaseId(), job.id, job.business, quoteApprovedStatus, quoteApprovedNext],
    );
    await startChase(input.query, job, phone);
    if (await writeApprovedStatus(token, fetchImpl, job)) result.notion += 1;
    console.info(`quote-approved ${job.business} ${job.id} -> ${quoteApprovedNext}`);
    result.advanced.push(job.id);
  }
  return {...result,...reportN2AutomationHolds("quote-approved",held.size)};
}
