import { neon } from "@neondatabase/serverless";
import type { Business } from "@/lib/jobs-app/types";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { platformDatabaseDecision } from "@/lib/platform/automations/types";
import type { KnownCalendarVisit, PlatformReadResult } from "@/lib/platform/workbench/connectors/types";
import { sampleWorkbenchActivity, sampleWorkbenchJobs } from "@/lib/platform/workbench/sample";
import type { JobCoreRecord, WorkbenchActivityEvent } from "@/lib/platform/workbench/types";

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
  if (!/^(select|with)\b/i.test(trimmed)) {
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

async function loadActivity(query: Query): Promise<Omit<WorkbenchActivityEvent, "occurredLabel">[]> {
  const events: Omit<WorkbenchActivityEvent, "occurredLabel">[] = [];

  if (await tableExists(query, "platform.quotes")) {
    const quotes = await query<{ notion_id: string; business: string; job_id: string | null; quote_number: string | null; status: string | null; copied_at: string | Date | null }>(
      `SELECT notion_id, business, job_id, quote_number, status, copied_at FROM platform.quotes ORDER BY copied_at DESC NULLS LAST LIMIT 40`,
    ).catch(() => []);
    for (const row of quotes) {
      const business = asBusiness(row.business);
      if (!business) continue;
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
      `SELECT notion_id, business, job_id, invoice_number, status, copied_at FROM platform.invoices WHERE coalesce(invoice_number, '') NOT LIKE 'TEST_INV_S%' ORDER BY copied_at DESC NULLS LAST LIMIT 40`,
    ).catch(() => []);
    for (const row of invoices) {
      const business = asBusiness(row.business);
      if (!business) continue;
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
      sql: `SELECT id::text AS id, job_id, business, step_key AS summary, created_at FROM platform.job_step_log ORDER BY created_at DESC LIMIT 40`,
    },
    {
      table: "platform.invoice_audit",
      kind: "invoice",
      sql: `SELECT id::text AS id, job_id, business, action AS summary, created_at FROM platform.invoice_audit ORDER BY created_at DESC LIMIT 40`,
    },
    {
      table: "platform.job_edits",
      kind: "job",
      sql: `SELECT id::text AS id, job_id, business, field AS summary, edited_at AS created_at FROM platform.job_edits ORDER BY edited_at DESC LIMIT 40`,
    },
    {
      table: "platform.status_edits",
      kind: "job",
      sql: `SELECT id::text AS id, job_id, business, status AS summary, edited_at AS created_at FROM platform.status_edits ORDER BY edited_at DESC LIMIT 40`,
    },
    {
      table: "platform.billing_events",
      kind: "quote",
      sql: `SELECT e.id::text AS id, d.job_id, d.business, e.action AS summary, e.created_at FROM platform.billing_events e JOIN platform.billing_docs d ON d.id = e.doc_id ORDER BY e.created_at DESC LIMIT 40`,
    },
  ];

  for (const audit of audits) {
    if (!(await tableExists(query, audit.table))) continue;
    const rows = await query<{ id: string; job_id: string | null; business: string | null; summary: string | null; created_at: string | Date | null }>(audit.sql).catch(() => []);
    for (const row of rows) {
      const business = asBusiness(row.business) ?? "emoro";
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
      `SELECT j.notion_id, j.business, j.status, j.status_raw, j.address, j.priority, j.emergency,
              j.work_order_number, j.email_thread_id, j.scheduled_at, j.google_calendar_event_id,
              j.intro_email_status, j.notion_created_at, j.edited_at, j.contact_state,
              t.name AS tenant_name, t.phone AS tenant_phone, t.email AS tenant_email
       FROM platform.jobs j
       LEFT JOIN LATERAL (
         SELECT name, phone, email FROM platform.job_tenants WHERE job_id = j.notion_id LIMIT 1
       ) t ON true
       WHERE coalesce(j.inactive, false) = false
         AND coalesce(j.notion_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(j.notion_id, '') NOT LIKE 'stage2cd-%-emoro' AND coalesce(j.notion_id, '') NOT LIKE 'stage2cd-%-emporo'
       ORDER BY j.edited_at DESC NULLS LAST
       LIMIT 300`,
    ).catch(async () => query<JobRow>(
      `SELECT notion_id, business, status, status_raw, address, priority,
              NULL::boolean AS emergency, NULL::text AS work_order_number, email_thread_id,
              scheduled_at, google_calendar_event_id, intro_email_status, notion_created_at,
              edited_at, contact_state, NULL::text AS tenant_name, NULL::text AS tenant_phone,
              NULL::text AS tenant_email
       FROM platform.jobs
       ORDER BY edited_at DESC NULLS LAST
       LIMIT 300`,
    ));
    const jobs = rows.flatMap((row) => {
      const job = toJob(row);
      return job ? [job] : [];
    });
    const knownCalendar: KnownCalendarVisit[] = jobs.flatMap((job) => job.calendarEventId
      ? [{ eventId: job.calendarEventId, business: job.business, jobId: job.jobId, start: job.scheduled, address: job.address }]
      : []);
    const workbenchTablesReady = await tableExists(query, "platform.workbench_sync_cursors");
    const activity = await loadActivity(query);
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
