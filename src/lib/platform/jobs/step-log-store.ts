import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { isStepSource, type StepSource } from "@/lib/jobs-app/step-library";
import type { StepChecklistJson, StepLogEntry } from "@/lib/jobs-app/step-log";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";

type StepLogRow = {
  id: string;
  job_id: string;
  business: string;
  step_key: string;
  outcome: string | null;
  contact_id: string | null;
  contact_label: string | null;
  recorded_at: Date | string | null;
  appointment_at: Date | string | null;
  source: string | null;
  note: string | null;
  checklist_json: StepChecklistJson | string | null;
  deleted_at: Date | string | null;
};

function stamp(value: Date | string | null | undefined): string {
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : "";
}

function checklistOf(value: StepChecklistJson | string | null): StepChecklistJson {
  if (!value) return {};
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as StepChecklistJson;
    } catch {
      return {};
    }
  }
  return value;
}

function fromRow(row: StepLogRow): StepLogEntry {
  return {
    id: row.id,
    jobId: row.job_id,
    business: row.business,
    stepKey: row.step_key,
    outcome: row.outcome ?? "done",
    contactId: row.contact_id ?? "",
    contactLabel: row.contact_label ?? "",
    recordedAt: stamp(row.recorded_at),
    appointmentAt: stamp(row.appointment_at),
    source: row.source ?? "manual",
    note: row.note ?? "",
    checklist: checklistOf(row.checklist_json),
    deletedAt: stamp(row.deleted_at),
  };
}

async function copyQuery(query?: Query | null): Promise<Query | null> {
  if (query) return query;
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return null;
  if (opened.branch === productionBranchId || opened.branch.includes(productionBranchId)) return null;
  if (opened.branch && opened.branch !== testBranchId && !opened.branch.includes(testBranchId)) return null;
  return opened.query;
}

function sameJobSql(column: string, placeholder: string): string {
  return `(${column} = ${placeholder} OR replace(lower(${column}), '-', '') = replace(lower(${placeholder}), '-', ''))`;
}

async function jobBelongsToBusiness(query: Query, jobId: string, business: string): Promise<boolean> {
  const rows = await query<{ notion_id: string }>(
    `SELECT notion_id FROM platform.jobs
     WHERE business = $2 AND ${sameJobSql("notion_id", "$1")}
     LIMIT 1`,
    [jobId, business],
  );
  return Boolean(rows[0]?.notion_id);
}

async function ensure(query: Query): Promise<void> {
  if(await runtimeSchemaVerified(query,"stepLog"))return;
  const source = readFileSync(join(process.cwd(), "db/migrations/054_job_step_log.sql"), "utf8");
  for (const statement of sqlStatements(source)) {
    if (statement.trim()) await query(statement);
  }
}

function compactId(jobId: string): string {
  return jobId.replace(/-/g, "").trim().toLowerCase();
}

export async function listJobStepLogs(jobId: string): Promise<StepLogEntry[]> {
  try {
    const query = await copyQuery();
    if (!query || !jobId.trim()) return [];
    await ensure(query);
    const rows = await query<StepLogRow>(
      `SELECT id, job_id, business, step_key, outcome, contact_id, contact_label, recorded_at, appointment_at, source, note, checklist_json, deleted_at
       FROM platform.job_step_log
       WHERE (job_id = $1 OR replace(job_id, '-', '') = replace($1, '-', '')) AND deleted_at IS NULL
       ORDER BY recorded_at DESC`,
      [jobId],
    );
    return rows.map(fromRow);
  } catch {
    return [];
  }
}

/** One query for the desktop /jobs/list payload. Keys are compact job ids. */
export async function listJobStepLogsForJobs(jobIds: readonly string[]): Promise<Map<string, StepLogEntry[]>> {
  const map = new Map<string, StepLogEntry[]>();
  const ids = [...new Set(jobIds.map(compactId).filter(Boolean))];
  if (ids.length === 0) return map;
  try {
    const query = await copyQuery();
    if (!query) return map;
    await ensure(query);
    const rows = await query<StepLogRow>(
      `SELECT id, job_id, business, step_key, outcome, contact_id, contact_label, recorded_at, appointment_at, source, note, checklist_json, deleted_at
       FROM platform.job_step_log
       WHERE lower(replace(job_id, '-', '')) = ANY($1::text[]) AND deleted_at IS NULL
       ORDER BY recorded_at DESC`,
      [ids],
    );
    for (const row of rows) {
      const key = compactId(row.job_id);
      const list = map.get(key) ?? [];
      list.push(fromRow(row));
      map.set(key, list);
    }
    return map;
  } catch {
    return map;
  }
}

export async function appendJobStepLog(input: {
  jobId: string;
  business: string;
  stepKey: string;
  outcome?: string;
  contactId?: string;
  contactLabel?: string;
  appointmentAt?: string;
  source?: string;
  note?: string;
  checklist?: StepChecklistJson;
  now?: string;
}, query?: Query | null): Promise<StepLogEntry | null> {
  try {
    const db = await copyQuery(query);
    if (!db || !input.jobId.trim() || !input.stepKey.trim() || !input.business.trim()) return null;
    await ensure(db);
    if (!(await jobBelongsToBusiness(db, input.jobId, input.business))) return null;
    const id = crypto.randomUUID();
    const recordedAt = input.now ?? new Date().toISOString();
    const source: StepSource = isStepSource(input.source) ? input.source : "manual";
    await db(
      `INSERT INTO platform.job_step_log
        (id, job_id, business, step_key, outcome, contact_id, contact_label, recorded_at, appointment_at, source, note, checklist_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, NULLIF($9, '')::timestamptz, $10, $11, $12::jsonb)`,
      [
        id,
        input.jobId,
        input.business,
        input.stepKey,
        input.outcome?.trim() || "done",
        input.contactId ?? "",
        input.contactLabel ?? "",
        recordedAt,
        input.appointmentAt ?? "",
        source,
        input.note ?? "",
        JSON.stringify(input.checklist ?? {}),
      ],
    );
    if (input.stepKey === "keys_collected") {
      await db(
        `UPDATE platform.jobs SET keys_collected_at = COALESCE(keys_collected_at, $2::timestamptz) WHERE replace(notion_id, '-', '') = replace($1, '-', '')`,
        [input.jobId, recordedAt],
      ).catch(() => undefined);
    }
    return {
      id,
      jobId: input.jobId,
      business: input.business,
      stepKey: input.stepKey,
      outcome: input.outcome?.trim() || "done",
      contactId: input.contactId ?? "",
      contactLabel: input.contactLabel ?? "",
      recordedAt,
      appointmentAt: input.appointmentAt ?? "",
      source,
      note: input.note ?? "",
      checklist: input.checklist ?? {},
      deletedAt: "",
    };
  } catch {
    return null;
  }
}

export async function updateJobStepChecklist(
  input: { id: string; jobId: string; business: string; checklist: StepChecklistJson },
  query?: Query | null,
): Promise<boolean> {
  try {
    const db = await copyQuery(query);
    if (!db || !input.id.trim() || !input.jobId.trim() || !input.business.trim()) return false;
    await ensure(db);
    const rows = await db<{ id: string }>(
      `UPDATE platform.job_step_log
       SET checklist_json = $4::jsonb
       WHERE id = $1 AND ${sameJobSql("job_id", "$2")} AND business = $3 AND deleted_at IS NULL
       RETURNING id`,
      [input.id, input.jobId, input.business, JSON.stringify(input.checklist)],
    );
    return Boolean(rows[0]?.id);
  } catch {
    return false;
  }
}

export async function undoJobStepLog(
  input: { id: string; jobId: string; business: string; now?: string },
  query?: Query | null,
): Promise<boolean> {
  try {
    const db = await copyQuery(query);
    if (!db || !input.id.trim() || !input.jobId.trim() || !input.business.trim()) return false;
    await ensure(db);
    const now = input.now ?? new Date().toISOString();
    const rows = await db<{ id: string }>(
      `UPDATE platform.job_step_log
       SET deleted_at = $4::timestamptz
       WHERE id = $1 AND ${sameJobSql("job_id", "$2")} AND business = $3 AND deleted_at IS NULL
       RETURNING id`,
      [input.id, input.jobId, input.business, now],
    );
    return Boolean(rows[0]?.id);
  } catch {
    return false;
  }
}

export async function loadKeysCollectedAt(jobId: string): Promise<string> {
  try {
    const query = await copyQuery();
    if (!query || !jobId.trim()) return "";
    await ensure(query);
    const rows = await query<{ keys_collected_at: Date | string | null }>(
      `SELECT keys_collected_at FROM platform.jobs WHERE replace(notion_id, '-', '') = replace($1, '-', '') LIMIT 1`,
      [jobId],
    );
    return stamp(rows[0]?.keys_collected_at);
  } catch {
    return "";
  }
}

export async function loadKeysCollectedMap(jobIds: readonly string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const ids = [...new Set(jobIds.map(compactId).filter(Boolean))];
  if (ids.length === 0) return map;
  try {
    const query = await copyQuery();
    if (!query) return map;
    await ensure(query);
    const rows = await query<{ id: string; keys_collected_at: Date | string | null }>(
      `SELECT lower(replace(notion_id, '-', '')) AS id, keys_collected_at
       FROM platform.jobs WHERE lower(replace(notion_id, '-', '')) = ANY($1::text[])`,
      [ids],
    );
    for (const row of rows) {
      const at = stamp(row.keys_collected_at);
      if (at) map.set(compactId(row.id), at);
    }
    return map;
  } catch {
    return map;
  }
}

export async function loadFirstBookingAtMap(jobIds: readonly string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const ids = [...new Set(jobIds.map(compactId).filter(Boolean))];
  if (ids.length === 0) return map;
  try {
    const query = await copyQuery();
    if (!query) return map;
    const rows = await query<{ id: string; first_booking_sms_at: Date | string | null }>(
      `SELECT lower(replace(notion_id, '-', '')) AS id, first_booking_sms_at
       FROM platform.jobs WHERE lower(replace(notion_id, '-', '')) = ANY($1::text[])`,
      [ids],
    );
    for (const row of rows) {
      const at = stamp(row.first_booking_sms_at);
      if (at) map.set(compactId(row.id), at);
    }
    return map;
  } catch {
    return map;
  }
}

export async function saveKeysCollectedAt(jobId: string, collected: boolean, now = new Date().toISOString()): Promise<string> {
  try {
    const query = await copyQuery();
    if (!query || !jobId.trim()) return "";
    await ensure(query);
    if (!collected) {
      await query(
        `UPDATE platform.jobs SET keys_collected_at = NULL WHERE replace(notion_id, '-', '') = replace($1, '-', '')`,
        [jobId],
      );
      return "";
    }
    await query(
      `UPDATE platform.jobs SET keys_collected_at = COALESCE(keys_collected_at, $2::timestamptz) WHERE replace(notion_id, '-', '') = replace($1, '-', '')`,
      [jobId, now],
    );
    return now;
  } catch {
    return "";
  }
}
