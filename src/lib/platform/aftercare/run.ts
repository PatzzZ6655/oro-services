import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import {openN2AutomationGuard,reportN2AutomationHolds} from "@/lib/platform/cutover/n2-automation";
import {neonOnlyOn} from "@/lib/platform/cutover/flags";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { postTelegram } from "@/lib/job-status/chase";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { ensureDismissals, loadDismissedKeys } from "@/lib/platform/aftercare/dismiss";
import { missedStepReplyMarkup, withoutDismissed, type MissedReplyMarkup } from "@/lib/platform/aftercare/mute";
import { findMissedSteps, missedStepThresholds, type MissedAlert, type MissedJob } from "@/lib/platform/aftercare/monitor";
import { nativeAftercareEnabled } from "@/lib/platform/drive/aftercare-quote";
import { platformSources } from "@/lib/platform/catalog";
import type { Business } from "@/lib/jobs-app/types";
import { neonOwnsJobId } from "@/lib/platform/cutover/owned-check";
import { invoiceExcludedFromAutomatedChasing } from "@/lib/platform/invoices/lifecycle-map";
import { readInvoiceLifecycleView } from "@/lib/platform/invoices/lifecycle-read";
import { invoiceChaseStillAllowed } from "@/lib/platform/invoices/lifecycle-write";
import { SQL_JOB_EXCLUDE_STAGE2C_J } from "@/lib/platform/invoices/synthetic-isolation";

export const missedStepCron = {
  path: "/api/platform/missed-steps",
  schedule: "0 8 * * *",
  timezone: "Australia/Melbourne",
  enabled: false as const,
  openClaw: "TZ=Australia/Melbourne cron '0 8 * * *' curl -fsS -X POST -H \"Authorization: Bearer $CRON_SECRET\" -H \"content-type: application/json\" -d '{\"dry_run\":true}' https://www.orosvc.com/api/platform/missed-steps",
};

type Row = {
  id: string;
  business: string | null;
  address: string | null;
  status: string | null;
  scheduled_at: string | null;
  completed_at: string | null;
  created_at: string | null;
  has_invoice: boolean | string | null;
  issue_date: string | null;
  invoice_status: string | null;
  paid: boolean | string | null;
  latest_visit: string | null;
  visit_id: string | null;
  visit_state: string | null;
  invoice_id: string | null;
};

function yes(value: boolean | string | null): boolean {
  return value === true || value === "t" || value === "true";
}

function dateOf(value: string | null): string {
  return (value ?? "").trim().slice(0, 10);
}

export async function loadMissedJobs(query: Query): Promise<MissedJob[]> {
  const rows = await query<Row>(
    `SELECT j.notion_id AS id, j.business, COALESCE(j.address, '') AS address, COALESCE(j.status, '') AS status,
        COALESCE(j.scheduled_at, '') AS scheduled_at, COALESCE(j.completed_at, '') AS completed_at,
        COALESCE(j.notion_created_at::text, '') AS created_at,
        EXISTS (SELECT 1 FROM platform.invoices i WHERE i.job_id = j.notion_id AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_S%') AS has_invoice,
        COALESCE((SELECT i.issue_date FROM platform.invoices i
          WHERE i.job_id = j.notion_id
            AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_S%'
            AND COALESCE(i.paid_date, '') = ''
            AND lower(COALESCE(i.status, '')) NOT LIKE 'paid%'
            AND lower(COALESCE(i.status, '')) NOT LIKE '%bad debt%'
          ORDER BY i.issue_date LIMIT 1), '') AS issue_date,
        COALESCE((SELECT i.status FROM platform.invoices i
          WHERE i.job_id = j.notion_id
            AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_S%'
            AND COALESCE(i.paid_date, '') = ''
            AND lower(COALESCE(i.status, '')) NOT LIKE 'paid%'
            AND lower(COALESCE(i.status, '')) NOT LIKE '%bad debt%'
          ORDER BY i.issue_date LIMIT 1), '') AS invoice_status,
        COALESCE((SELECT i.notion_id FROM platform.invoices i
          WHERE i.job_id = j.notion_id
            AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_S%'
            AND COALESCE(i.paid_date, '') = ''
            AND lower(COALESCE(i.status, '')) NOT LIKE 'paid%'
            AND lower(COALESCE(i.status, '')) NOT LIKE '%bad debt%'
          ORDER BY i.issue_date LIMIT 1), '') AS invoice_id,
        EXISTS (SELECT 1 FROM platform.invoices i
          WHERE i.job_id = j.notion_id
            AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_S%'
            AND (COALESCE(i.paid_date, '') <> '' OR lower(COALESCE(i.status, '')) LIKE 'paid%')) AS paid,
        COALESCE((SELECT v.visit_date FROM platform.job_visits v
          WHERE v.job_id = j.notion_id AND btrim(v.visit_date) <> ''
          ORDER BY v.visit_date DESC, COALESCE(v.visit_time, '') DESC LIMIT 1), '') AS latest_visit,
        COALESCE((SELECT v.id FROM platform.job_visits v
          WHERE v.job_id = j.notion_id AND btrim(v.visit_date) <> ''
          ORDER BY v.visit_date DESC, COALESCE(v.visit_time, '') DESC LIMIT 1), '') AS visit_id,
        COALESCE((SELECT CASE
            WHEN EXISTS (SELECT 1 FROM platform.leaves l WHERE l.visit_id = v.id) THEN 'recorded'
            WHEN EXISTS (
              SELECT 1 FROM platform.departures d
              JOIN platform.leaves l ON replace(l.job_id, '-', '') = replace(d.job_id, '-', '') AND l.left_at >= d.departed_at
              WHERE replace(d.job_id, '-', '') = replace(j.notion_id, '-', '')
            ) THEN 'recorded'
            WHEN EXISTS (
              SELECT 1 FROM platform.departures d
              WHERE replace(d.job_id, '-', '') = replace(j.notion_id, '-', '')
                AND d.departed_at > TIMESTAMPTZ '2001-01-01'
                AND d.result_text LIKE '%"skipped":true%'
            ) THEN 'recorded'
            WHEN COALESCE(j.departed_at, '') <> '' AND left(j.departed_at, 10) >= left(v.visit_date, 10) THEN 'recorded'
            ELSE 'open' END
          FROM platform.job_visits v
          WHERE v.job_id = j.notion_id AND btrim(v.visit_date) <> ''
          ORDER BY v.visit_date DESC, COALESCE(v.visit_time, '') DESC LIMIT 1),
          CASE WHEN COALESCE(j.scheduled_at, '') <> '' AND COALESCE(j.departed_at, '') <> '' AND left(j.departed_at, 10) >= left(j.scheduled_at, 10) THEN 'recorded' ELSE '' END) AS visit_state
      FROM platform.jobs j
      WHERE COALESCE(j.status, '') NOT IN ('Cancelled', 'Complete', 'Bad Debt', 'Refund', 'Combined', 'Draft')
        AND ${SQL_JOB_EXCLUDE_STAGE2C_J}`,
  );
  return rows.flatMap((row) => {
    if (row.business !== "emoro" && row.business !== "emporo") return [];
    return [{
      id: row.id,
      business: row.business,
      address: row.address ?? "",
      status: row.status ?? "",
      scheduledDate: dateOf(row.scheduled_at),
      since: dateOf(row.created_at),
      completedDate: dateOf(row.completed_at),
      hasInvoice: yes(row.has_invoice),
      invoiceIssueDate: dateOf(row.issue_date),
      invoicePaid: yes(row.paid),
      invoiceStatus: readInvoiceLifecycleView({
        status: row.invoice_status ?? "",
        paidDate: yes(row.paid) ? "paid" : "",
      }).status,
      latestVisitDate: dateOf(row.latest_visit),
      visitId: (row.visit_id ?? "").trim(),
      visitRecorded: row.visit_state === "recorded",
      invoiceId: (row.invoice_id ?? "").trim(),
    }];
  });
}

const notionVersion = "2025-09-03";

function notionText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { title?: { plain_text?: string }[]; select?: { name?: string }; date?: { start?: string } };
  if (Array.isArray(row.title)) return row.title.map((part) => part.plain_text ?? "").join("").trim();
  if (typeof row.select?.name === "string") return row.select.name;
  if (typeof row.date?.start === "string") return row.date.start.slice(0, 10);
  return "";
}

/** Mark as Job Finish from Notion. The copy database can lag these two fields. */
export async function readFinishedJobs(fetchImpl: typeof fetch, env: object = process.env,strict=false): Promise<MissedJob[]> {
  const token = (env as { NOTION_TOKEN?: string }).NOTION_TOKEN?.trim() ?? "";
  if (!token){if(strict)throw Error("N2 mixed finished source not configured");return []}
  const jobs: MissedJob[] = [];
  for (const business of ["emoro", "emporo"] as const satisfies readonly Business[]) {
    let cursor = "";
    for (let page = 0; page < 5; page += 1) {
      const response = await fetchImpl(`https://api.notion.com/v1/data_sources/${platformSources[business].jobs}/query`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
        body: JSON.stringify({
          page_size: 100,
          ...(cursor ? { start_cursor: cursor } : {}),
          filter: { property: "Status", select: { equals: "Mark as Job Finish" } },
        }),
        signal: AbortSignal.timeout(20_000),
      }).catch(() => null);
      if (!response?.ok){if(strict)throw Error("N2 finished jobs list unavailable");break}
      const json = (await response.json()) as { results?: { id?: string; properties?: Record<string, unknown> }[]; has_more?: boolean; next_cursor?: string | null };
      if(strict&&(!Array.isArray(json.results)||typeof json.has_more!=="boolean"))throw Error("N2 finished jobs list incomplete");
      for (const item of json.results ?? []) {
        const id = (item.id ?? "").trim();
        if (!id) continue;
        const properties = item.properties ?? {};
        jobs.push({
          id,
          business,
          address: notionText(properties.Job),
          status: "Mark as Job Finish",
          scheduledDate: "",
          since: "",
          completedDate: notionText(properties["Completed At"]),
          hasInvoice: false,
          invoiceIssueDate: "",
          invoicePaid: false,
        });
      }
      if (!json.has_more) break;
      if(!json.next_cursor||json.next_cursor===cursor||page===4){if(strict)throw Error("N2 finished jobs cursor incomplete");break}
      cursor = json.next_cursor;
    }
  }
  return jobs;
}

function sameId(left: string, right: string): boolean {
  return left.replace(/-/g, "").toLowerCase() === right.replace(/-/g, "").toLowerCase();
}

/** Notion wins for status and completed date when the copy is behind. */
export function mergeFinishedJobs(copy: readonly MissedJob[], notion: readonly MissedJob[]): MissedJob[] {
  const merged = copy.map((job) => ({ ...job }));
  for (const job of notion) {
    const current = merged.find((item) => sameId(item.id, job.id));
    if (!current) {
      merged.push(job);
      continue;
    }
    current.status = job.status;
    if (job.completedDate) current.completedDate = job.completedDate;
    if (!current.address && job.address) current.address = job.address;
  }
  return merged;
}

async function ensure(query: Query): Promise<void> {
  if(await runtimeSchemaVerified(query,"aftercare"))return;
  const source = readFileSync(join(process.cwd(), "db/migrations/036_missed_step_alerts.sql"), "utf8");
  for (const statement of sqlStatements(source)) await query(statement);
}

async function alreadyToday(query: Query, today: string): Promise<Set<string>> {
  const rows = await query<{ job_id: string; kind: string }>(
    `SELECT job_id, kind FROM platform.missed_step_alerts WHERE alerted_on = $1`,
    [today],
  );
  return new Set(rows.map((row) => `${row.job_id}:${row.kind}`));
}

export async function runMissedSteps(input: {
  query: Query;
  today: string;
  dryRun: boolean;
  fixtureHoldCapture?:boolean;
  env?: object;
  send?: (alert: MissedAlert) => Promise<boolean>;
}): Promise<{ ok: true; dryRun: boolean; flag: boolean; skipped?: string; thresholds: typeof missedStepThresholds; alerts: (MissedAlert & { reply_markup?: MissedReplyMarkup })[]; sent: number;held?:number }> {
  const env = input.env ?? process.env;
  const authorityGuard=await openN2AutomationGuard(input.query,env,input.fixtureHoldCapture===true,true);
  const held=new Set<string>();
  const flag = nativeAftercareEnabled(env);
  const isHeld=async(id:string,eventIdentity:string)=>{if(await authorityGuard?.(id,{flow:"missed-steps",eventIdentity,dryRun:input.dryRun||!flag})){held.add(id.replace(/-/g,"").toLowerCase());return true}return false};
  const notionFinished = neonOnlyOn(env)?[]:await readFinishedJobs(fetch,env,!!authorityGuard).catch(e=>{if(authorityGuard)throw e;return []});
  const olderFinished = [];
  for (const job of notionFinished) {
    if(await isHeld(job.id,JSON.stringify(["legacy-source-candidate",job.id])))continue;
    if (await neonOwnsJobId(job.id, input.query)) continue;
    olderFinished.push(job);
  }
  const jobs = mergeFinishedJobs(await loadMissedJobs(input.query), olderFinished);
  let dismissed = new Set<string>();
  try {
    await ensureDismissals(input.query);
    dismissed = await loadDismissedKeys(input.query);
  } catch(e) {
    if(authorityGuard)throw e;
    dismissed = new Set();
  }
  const alerts:MissedAlert[]=[];
  for(const alert of withoutDismissed(findMissedSteps(jobs,input.today),dismissed))if(!(await isHeld(alert.jobId,JSON.stringify([alert.kind,alert.occurrence]))))alerts.push(alert);
  if (input.dryRun) {
    const secret = typeof (env as { TELEGRAM_WEBHOOK_SECRET?: unknown }).TELEGRAM_WEBHOOK_SECRET === "string"
      ? (env as { TELEGRAM_WEBHOOK_SECRET: string }).TELEGRAM_WEBHOOK_SECRET
      : "";
    return {
      ok: true,
      dryRun: true,
      flag,
      thresholds: missedStepThresholds,
      alerts: alerts.map((alert) => ({ ...alert, reply_markup: missedStepReplyMarkup(alert, secret) })),
      sent: 0,...reportN2AutomationHolds("missed-steps",held.size),
    };
  }
  if (!flag) {
    return { ok: true, dryRun: false, flag, skipped: "off", thresholds: missedStepThresholds, alerts: [], sent: 0 };
  }
  await ensure(input.query);
  const seen = await alreadyToday(input.query, input.today);
  let sent = 0;
  for (const alert of alerts) {
    const key = `${alert.jobId}:${alert.kind}`;
    if (seen.has(key)) continue;
    if (alert.kind === "unpaid") {
      const invoiceId = (jobs.find((job) => job.id === alert.jobId)?.invoiceId ?? "").trim();
      const business = jobs.find((job) => job.id === alert.jobId)?.business ?? "";
      if (!invoiceId || !business || !(await invoiceChaseStillAllowed(input.query, { business, notionId: invoiceId }))) continue;
    }
    const told = input.send ? await input.send(alert).catch(() => false) : false;
    if (!told) continue;
    await input.query(
      `INSERT INTO platform.missed_step_alerts (job_id, kind, alerted_on) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [alert.jobId, alert.kind, input.today],
    );
    sent += 1;
  }
  return { ok: true, dryRun: false, flag, thresholds: missedStepThresholds, alerts, sent,...reportN2AutomationHolds("missed-steps",held.size) };
}
