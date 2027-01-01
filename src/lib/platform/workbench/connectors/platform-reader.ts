import {invoiceProgress,quoteProgress,type InvoiceRow,type QuoteRow} from "@/lib/jobs-app/financial-progress";
import {notionInvoiceDeskState} from "@/lib/platform/invoices/sent-status";
import { neon } from "@neondatabase/serverless";
import type { Business } from "@/lib/jobs-app/types";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { platformDatabaseDecision } from "@/lib/platform/automations/types";
import type { KnownCalendarVisit, PlatformReadResult } from "@/lib/platform/workbench/connectors/types";
import { sampleWorkbenchActivity, sampleWorkbenchJobs } from "@/lib/platform/workbench/sample";
import type { JobCoreRecord, WorkbenchActivityEvent } from "@/lib/platform/workbench/types";
import { emailIsMuted, phoneIsMuted, muteJobKey, type ContactMute } from "@/lib/platform/contacts/mute";
import { SQL_JOB_EXCLUDE_STAGE2C_J,SQL_INVOICE_PRODUCTION_VISIBLE_I,SQL_BILLING_DOC_EXCLUDE_STAGE2C } from "@/lib/platform/invoices/synthetic-isolation";

// Explicit test markers only, not substring matches such as normal "pressure test".
export const SQL_WORKBENCH_VISIBLE_JOB_J = `${SQL_JOB_EXCLUDE_STAGE2C_J}
 AND lower(trim(coalesce(j.title,''))) !~ '^test([[:space:]_:-]|$)'
 AND lower(trim(coalesce(j.address,''))) !~ '^test([[:space:]_:-]|$)'
 AND NOT EXISTS(SELECT 1 FROM platform.contacts c WHERE c.notion_id=j.customer_id AND c.business=j.business AND upper(trim(c.name))='TEST')`;
export type PlatformReaderEnv = NodeJS.ProcessEnv | {
  PLATFORM_DATABASE_URL?: string;
  DATABASE_URL?: string;
};

function platformUrl(env: PlatformReaderEnv = process.env): string {
  return env.PLATFORM_DATABASE_URL?.trim() || env.DATABASE_URL?.trim() || "";
}

function asIso(value: unknown): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : value;
  }
  return "";
}

function asBusiness(value: unknown): Business | null {
  return value === "emoro" || value === "emporo" ? value : null;
}

/** Rejects anything that is not a read. Workbench never writes Neon. */
export function assertReadOnlySql(sql: string): void {
  const trimmed = sql.trim();
  if (!/^(select|with)\b/i.test(trimmed)||/\b(insert|update|delete|alter|drop|truncate|create|copy|grant|revoke|call)\b/i.test(trimmed)||trimmed.includes(";")) {
    throw new Error("Workbench platform reader is read-only.");
  }
}

export function readOnlyQuery(query: Query): Query {
  return async (text, params = []) => {
    assertReadOnlySql(text);
    return query(text, params);
  };
}

async function tableExists(query: Query, name: string): Promise<boolean> {
  const rows = await query<{ exists: boolean }>(`SELECT to_regclass($1) IS NOT NULL AS exists`, [name]).catch(() => []);
  return rows[0]?.exists === true;
}

async function openPlatformQuery(env: PlatformReaderEnv = process.env): Promise<Query | null> {
  const url = platformUrl(env);
  const decision = platformDatabaseDecision(url);
  if (decision !== "check") return null;
  try {
    const sql = neon(databaseConnectionString(url));
    const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
    return readOnlyQuery(query);
  } catch {
    return null;
  }
}

type JobRow = {
  notion_id: string;
  business: string;
  title?:string|null;
  status: string | null;
  status_raw: string | null;
  address: string | null;
  priority: string | null;
  emergency: boolean | null;
  work_order_number: string | null;
  email_thread_id: string | null;
  scheduled_at: string | null;
  google_calendar_event_id: string | null;
  intro_email_status: string | null;
  notion_created_at: string | Date | null;
  edited_at: string | Date | null;
  tenant_name: string | null;
  tenant_phone: string | null;
  tenant_email: string | null;
  contact_state: string | null;
  quote_rows?:QuoteRow[]|null;
  invoice_rows?:(InvoiceRow&{paidDate?:string|null})[]|null;
};

function toJob(row: JobRow): JobCoreRecord | null {
  const business = asBusiness(row.business);
  if (!business || !row.notion_id) return null;
  const status = (row.status_raw || row.status || "").trim();
  return {
    jobId: row.notion_id,
    business,
    status,
    address: row.address ?? "",
    title:row.title??undefined,
    tenantName: row.tenant_name ?? "",
    tenantPhone: row.tenant_phone ?? "",
    tenantEmail: row.tenant_email ?? undefined,
    priority: row.emergency ? "Urgent safety" : (row.priority ?? ""),
    workOrderNumber: row.work_order_number ?? undefined,
    emailThreadId: row.email_thread_id ?? undefined,
    scheduled: row.scheduled_at ?? undefined,
    createdAt: asIso(row.notion_created_at) || undefined,
    updatedAt: asIso(row.edited_at) || asIso(row.notion_created_at) || undefined,
    introStatus: row.intro_email_status ?? undefined,
    vacant: row.contact_state === "vacant_key_pickup",
    bookingConfirmed: Boolean(row.google_calendar_event_id?.trim() && row.scheduled_at?.trim()),
    calendarEventId: row.google_calendar_event_id ?? undefined,
    manualStatusConfirmed: true,
    ...(Array.isArray(row.quote_rows)?{quoteState:quoteProgress(status,row.quote_rows)}:{}),
    ...(Array.isArray(row.invoice_rows)?{invoiceState:invoiceProgress(row.invoice_rows.map(invoice=>({...invoice,...notionInvoiceDeskState(invoice.status??"",invoice.paidDate??"")})))}:{}),
  };
}

function sampleResult(error: string, mode: PlatformReadResult["mode"] = "sample"): PlatformReadResult {
  const jobs = sampleWorkbenchJobs();
  return {
    mode,
    jobs,
    activity: sampleWorkbenchActivity(),
    knownCalendar: jobs.flatMap((job) => job.calendarEventId
      ? [{ eventId: job.calendarEventId, business: job.business, jobId: job.jobId, start: job.scheduled, address: job.address }]
      : []),
    workbenchTablesReady: false,
    error,
    dataStale: mode !== "sample",
    writesDatabase: false,
  };
}

async function loadActivity(query: Query,strict=false): Promise<Omit<WorkbenchActivityEvent, "occurredLabel">[]> {
  const events: Omit<WorkbenchActivityEvent, "occurredLabel">[] = [];

  if (await tableExists(query, "platform.quotes")) {
    const quotes = await query<{ notion_id: string; business: string; job_id: string | null; quote_number: string | null; status: string | null; copied_at: string | Date | null }>(
      `SELECT q.notion_id,q.business,q.job_id,q.quote_number,q.status,q.copied_at FROM platform.quotes q JOIN platform.jobs j ON j.notion_id=q.job_id AND j.business=q.business WHERE ${SQL_WORKBENCH_VISIBLE_JOB_J} AND coalesce(q.quote_number,'') !~ '^TEST_Q_S[0-9]+$' ORDER BY q.copied_at DESC NULLS LAST LIMIT 80`,
    ).catch(error=>{if(strict)throw error;return []});
    for (const row of quotes) {
      const business = asBusiness(row.business);
      if (!business||!asIso(row.copied_at)) continue;
      events.push({
        id: `quote-${row.notion_id}`,
        kind: "quote",
        sourceTable: "platform.quotes",
        jobId: row.job_id,
        business,
        summary: `Quote ${row.quote_number || row.notion_id} ${row.status || ""}`.trim(),
        occurredAt: asIso(row.copied_at) || new Date().toISOString(),
      });
    }
  }

  if (await tableExists(query, "platform.invoices")) {
    const invoices = await query<{ notion_id: string; business: string; job_id: string | null; invoice_number: string | null; status: string | null; copied_at: string | Date | null }>(
      `SELECT i.notion_id,i.business,i.job_id,i.invoice_number,i.status,i.copied_at FROM platform.invoices i JOIN platform.jobs j ON j.notion_id=i.job_id AND j.business=i.business WHERE ${SQL_WORKBENCH_VISIBLE_JOB_J} AND ${SQL_INVOICE_PRODUCTION_VISIBLE_I} ORDER BY i.copied_at DESC NULLS LAST LIMIT 80`,
    ).catch(error=>{if(strict)throw error;return []});
    for (const row of invoices) {
      const business = asBusiness(row.business);
      if (!business||!asIso(row.copied_at)) continue;
      events.push({
        id: `invoice-${row.notion_id}`,
        kind: "invoice",
        sourceTable: "platform.invoices",
        jobId: row.job_id,
        business,
        summary: `Invoice ${row.invoice_number || row.notion_id} ${row.status || ""}`.trim(),
        occurredAt: asIso(row.copied_at) || new Date().toISOString(),
      });
    }
  }

  const audits: Array<{ table: string; kind: WorkbenchActivityEvent["kind"]; sql: string }> = [
    {
      table: "platform.job_step_log",
      kind: "job",
      sql: `SELECT l.id::text AS id,l.job_id,l.business,l.step_key AS summary,l.recorded_at AS created_at FROM platform.job_step_log l JOIN platform.jobs j ON j.notion_id=l.job_id AND j.business=l.business WHERE l.deleted_at IS NULL AND ${SQL_WORKBENCH_VISIBLE_JOB_J} ORDER BY l.recorded_at DESC LIMIT 60`,
    },
    {
      table: "platform.invoice_audit",
      kind: "invoice",
      sql: `SELECT a.id::text AS id,i.job_id,i.business,a.action AS summary,a.at AS created_at FROM platform.invoice_audit a JOIN platform.invoices i ON i.invoice_number=a.number JOIN platform.jobs j ON j.notion_id=i.job_id AND j.business=i.business WHERE ${SQL_WORKBENCH_VISIBLE_JOB_J} AND ${SQL_INVOICE_PRODUCTION_VISIBLE_I} AND (SELECT count(*) FROM platform.invoices i2 WHERE i2.invoice_number=a.number)=1 ORDER BY a.at DESC LIMIT 60`,
    },
    {
      table: "platform.job_edits",
      kind: "job",
      sql: `SELECT e.id::text AS id,e.job_id,e.business,e.action AS summary,e.at AS created_at FROM platform.job_edits e JOIN platform.jobs j ON j.notion_id=e.job_id AND j.business=e.business WHERE ${SQL_WORKBENCH_VISIBLE_JOB_J} ORDER BY e.at DESC LIMIT 60`,
    },
    {
      table: "platform.status_edits",
      kind: "job",
      sql: `SELECT e.id::text AS id,e.job_id,e.business,e.to_status AS summary,e.at AS created_at FROM platform.status_edits e JOIN platform.jobs j ON j.notion_id=e.job_id AND j.business=e.business WHERE ${SQL_WORKBENCH_VISIBLE_JOB_J} ORDER BY e.at DESC LIMIT 60`,
    },
    {
      table: "platform.billing_events",
      kind: "quote",
      sql: `SELECT e.id::text AS id,d.job_id,d.business,e.action AS summary,e.at AS created_at FROM platform.billing_events e JOIN platform.billing_docs d ON d.id=e.doc_id JOIN platform.jobs j ON j.notion_id=d.job_id AND j.business=d.business WHERE ${SQL_WORKBENCH_VISIBLE_JOB_J} AND ${SQL_BILLING_DOC_EXCLUDE_STAGE2C} AND coalesce(d.is_test,false)=false ORDER BY e.at DESC LIMIT 60`,
    },
  ];

  for (const audit of audits) {
    if (!(await tableExists(query, audit.table))) continue;
    const rows = await query<{ id: string; job_id: string | null; business: string | null; summary: string | null; created_at: string | Date | null }>(audit.sql).catch(error=>{if(strict)throw error;return []});
    for (const row of rows) {
      const business = asBusiness(row.business);if(!business||!asIso(row.created_at))continue;
      events.push({
        id: `${audit.table}-${row.id}`,
        kind: audit.kind,
        sourceTable: audit.table,
        jobId: row.job_id,
        business,
        summary: (row.summary || audit.table).trim(),
        occurredAt: asIso(row.created_at) || new Date().toISOString(),
      });
    }
  }

  return events;
}

export async function readPlatformWorkbench(input: {
  query?: Query | null;
  env?: PlatformReaderEnv;
  strict?:boolean;
} = {}): Promise<PlatformReadResult> {
  const env = input.env ?? process.env;
  const url = platformUrl(env);
  const decision = platformDatabaseDecision(url);
  if (!input.query && decision === "missing") {
    return sampleResult("Platform database is not configured. Showing preview sample data.");
  }
  if (!input.query && decision === "refused") {
    return sampleResult("Refusing the production database. Showing preview sample data.", "stale");
  }

  const query = input.query ? readOnlyQuery(input.query) : await openPlatformQuery(env);
  if (!query) {
    return sampleResult("Platform database could not be opened. Showing preview sample data.", "stale");
  }

  try {
    if (!(await tableExists(query, "platform.jobs"))) {
      return sampleResult("platform.jobs is not available. Showing preview sample data.", "stale");
    }
    const rows = await query<JobRow>(
      `SELECT j.notion_id, j.business, j.status, j.status_raw, j.address, j.priority, j.emergency, j.title,
              j.work_order_number, j.email_thread_id, j.scheduled_at, j.google_calendar_event_id,
              j.intro_email_status, j.notion_created_at, j.edited_at, j.contact_state,
              t.name AS tenant_name, t.phone AS tenant_phone, t.email AS tenant_email,
              ${input.strict?`(SELECT coalesce(jsonb_agg(jsonb_build_object('quoteId',q.quote_number,'status',q.status)),'[]'::jsonb) FROM platform.quotes q WHERE q.business=j.business AND replace(q.job_id,'-','')=replace(j.notion_id,'-','') AND coalesce(q.quote_number,'') !~ '^TEST_Q_S[0-9]+$') AS quote_rows,
              (SELECT coalesce(jsonb_agg(jsonb_build_object('invoiceNumber',i.invoice_number,'invoiceType',i.invoice_type,'status',i.status,'paidDate',i.paid_date)),'[]'::jsonb) FROM platform.invoices i WHERE i.business=j.business AND replace(i.job_id,'-','')=replace(j.notion_id,'-','') AND ${SQL_INVOICE_PRODUCTION_VISIBLE_I}) AS invoice_rows`:"NULL::jsonb AS quote_rows, NULL::jsonb AS invoice_rows"}
       FROM platform.jobs j
       LEFT JOIN LATERAL (
         SELECT name, phone, email FROM platform.job_tenants WHERE job_id = j.notion_id AND business=j.business ORDER BY name NULLS LAST,phone NULLS LAST LIMIT 1
       ) t ON true
       WHERE coalesce(j.inactive, false) = false
         AND ${SQL_WORKBENCH_VISIBLE_JOB_J}
       ORDER BY j.edited_at DESC NULLS LAST
       LIMIT ${input.strict?1001:300}`,
    ).catch(async (error) => {if(input.strict)throw error;return query<JobRow>(
      `SELECT notion_id, business, status, status_raw, address, priority,
              NULL::boolean AS emergency, NULL::text AS work_order_number, email_thread_id,
              scheduled_at, google_calendar_event_id, intro_email_status, notion_created_at,
              edited_at, contact_state, NULL::text AS tenant_name, NULL::text AS tenant_phone,
              NULL::text AS tenant_email
       FROM platform.jobs j
       WHERE coalesce(j.inactive,false)=false AND ${SQL_WORKBENCH_VISIBLE_JOB_J}
       ORDER BY edited_at DESC NULLS LAST
       LIMIT 300`,
    )});
    if(input.strict&&rows.length>1000)throw new Error("Platform job read incomplete; cap reached.");
    const jobs = rows.flatMap((row) => {
      const job = toJob(row);
      return job ? [job] : [];
    });
    // Use the existing normalized mute semantics, in one read for this job set.
    // A failed mute read may not expose stale contact channels or generate mail/SMS drafts.
    if (jobs.some(job => job.tenantPhone || job.tenantEmail)) {
      try {
        const ids = [...new Set(jobs.map(job => muteJobKey(job.jobId)))];
        const mutes = await query<{job_id:string;kind:string;value:string}>(`SELECT job_id,kind,value FROM platform.contact_mutes WHERE lower(replace(job_id,'-',''))=ANY($1::text[])`,[ids]);
        const byJob = new Map<string, ContactMute[]>();
        for (const row of mutes) {
          if (row.kind !== "phone" && row.kind !== "email") continue;
          const id = muteJobKey(row.job_id);
          const items=byJob.get(id) ?? [];
          items.push({kind:row.kind,value:row.value});
          byJob.set(id,items);
        }
        for (const job of jobs) {
          const checked=byJob.get(muteJobKey(job.jobId)) ?? [];
          if (job.vacant || phoneIsMuted(job.tenantPhone,checked)) job.tenantPhone="";
          if (job.vacant || (job.tenantEmail && emailIsMuted(job.tenantEmail,checked))) job.tenantEmail=undefined;
        }
      } catch (error) {
        if (input.strict) throw error;
        // Keep the real job visible, but do not present unverified contact channels.
        for (const job of jobs) { job.tenantPhone="";job.tenantEmail=undefined; }
      }
    }
    const knownCalendar: KnownCalendarVisit[] = jobs.flatMap((job) => job.calendarEventId
      ? [{ eventId: job.calendarEventId, business: job.business, jobId: job.jobId, start: job.scheduled, address: job.address }]
      : []);
    const workbenchTablesReady = await tableExists(query, "platform.workbench_sync_cursors");
    const activity = await loadActivity(query,input.strict===true);
    return {
      mode: "live",
      jobs,
      activity,
      knownCalendar,
      workbenchTablesReady,
      error: workbenchTablesReady ? "" : "Workbench tables from 060_workbench_intelligence.sql are not applied yet.",
      dataStale: false,
      writesDatabase: false,
    };
  } catch (caught) {
    const error = caught instanceof Error ? caught.message : "Platform read failed.";
    return sampleResult(error, "stale");
  }
}
