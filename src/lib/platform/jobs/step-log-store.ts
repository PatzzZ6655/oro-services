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

async function copyQuery(): Promise<Query | null> {
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return null;
  if (opened.branch === productionBranchId || opened.branch.includes(productionBranchId)) return null;
  if (opened.branch && opened.branch !== testBranchId && !opened.branch.includes(testBranchId)) return null;
  return opened.query;
}

async function ensure(query: Query): Promise<void> {
  const source = readFileSync(join(process.cwd(), "db/migrations/054_job_step_log.sql"), "utf8");
  for (const statement of sqlStatements(source)) {
    if (statement.trim()) await query(statement);
  }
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
}): Promise<StepLogEntry | null> {
  try {
    const query = await copyQuery();
    if (!query || !input.jobId.trim() || !input.stepKey.trim()) return null;
    await ensure(query);
    const id = crypto.randomUUID();
    const recordedAt = input.now ?? new Date().toISOString();
    const source: StepSource = isStepSource(input.source) ? input.source : "manual";
    await query(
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
      await query(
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

export async function updateJobStepChecklist(id: string, checklist: StepChecklistJson): Promise<boolean> {
  try {
    const query = await copyQuery();
    if (!query || !id.trim()) return false;
    await ensure(query);
    await query(
      `UPDATE platform.job_step_log SET checklist_json = $2::jsonb WHERE id = $1 AND deleted_at IS NULL`,
      [id, JSON.stringify(checklist)],
    );
    return true;
  } catch {
    return false;
  }
}

export async function undoJobStepLog(id: string, now = new Date().toISOString()): Promise<boolean> {
  try {
    const query = await copyQuery();
    if (!query || !id.trim()) return false;
    await ensure(query);
    await query(
      `UPDATE platform.job_step_log SET deleted_at = $2::timestamptz WHERE id = $1 AND deleted_at IS NULL`,
      [id, now],
    );
    return true;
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
