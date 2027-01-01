import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { quoteFirstChosen } from "@/lib/jobs-app/job-details";
import { loadJob, patchJob } from "@/lib/jobs-app/job-record";
import { planStepSkip, type SkippableStep } from "@/lib/jobs-app/step-skip";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { testBranchId } from "@/lib/platform/automations/types";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { loadIntroDetails } from "@/lib/platform/jobs/intro-details";
import type { Business } from "@/lib/jobs-app/types";

export type JobStepMarks = {
  introSkippedAt: string;
  smsSkippedAt: string;
  bookSkippedAt: string;
  quoteSkippedAt: string;
  departSkippedAt: string;
  photoSkippedAt: string;
  chaseStep: number;
  statusStepMode: string;
};

const emptyMarks = (): JobStepMarks => ({ introSkippedAt: "", smsSkippedAt: "", bookSkippedAt: "", quoteSkippedAt: "", departSkippedAt: "", photoSkippedAt: "", chaseStep: 0, statusStepMode: "" });

function compact(id: string): string {
  return id.replace(/-/g, "");
}

async function ensure(query: Query): Promise<void> {
  if(await runtimeSchemaVerified(query,"stepMarks"))return;
    for (const file of ["039_step_skips.sql", "040_quote_skip.sql", "041_flow_skips.sql"]) {
    const source = readFileSync(join(process.cwd(), "db/migrations", file), "utf8");
    for (const statement of sqlStatements(source)) {
      if (statement.trim()) await query(statement);
    }
  }
}

export async function loadJobStepMarks(jobIds: readonly string[]): Promise<Map<string, JobStepMarks>> {
  const ids = [...new Set(jobIds.map(compact).filter(Boolean))];
  const marks = new Map<string, JobStepMarks>();
  if (ids.length === 0) return marks;
  try {
    const opened = await openBillingQuery();
    if (!opened || opened.branch !== testBranchId) return marks;
    await ensure(opened.query);
    const skips = await opened.query<{ id: string; intro_skipped_at: Date | string | null; sms_skipped_at: Date | string | null; book_skipped_at: Date | string | null; quote_skipped_at: Date | string | null; depart_skipped_at: Date | string | null; photo_skipped_at: Date | string | null }>(
      `SELECT replace(notion_id, '-', '') AS id, intro_skipped_at, sms_skipped_at, book_skipped_at, quote_skipped_at, depart_skipped_at, photo_skipped_at
       FROM platform.jobs WHERE replace(notion_id, '-', '') = ANY($1::text[])`,
      [ids],
    );
    const chases = await opened.query<{ id: string; step: number | null }>(
      `SELECT replace(job_id, '-', '') AS id, step FROM platform.tenant_chases
       WHERE stopped_at IS NULL AND replace(job_id, '-', '') = ANY($1::text[])`,
      [ids],
    ).catch(() => []);
    for (const row of skips) {
      marks.set(row.id, {
        introSkippedAt: stamp(row.intro_skipped_at),
        smsSkippedAt: stamp(row.sms_skipped_at),
        bookSkippedAt: stamp(row.book_skipped_at),
        quoteSkippedAt: stamp(row.quote_skipped_at),
        departSkippedAt: stamp(row.depart_skipped_at),
        photoSkippedAt: stamp(row.photo_skipped_at),
        chaseStep: 0,
        statusStepMode: "",
      });
    }
    const modes = await opened.query<{ id: string; status_step_mode: string | null }>(
      `SELECT replace(notion_id, '-', '') AS id, status_step_mode FROM platform.jobs WHERE replace(notion_id, '-', '') = ANY($1::text[])`,
      [ids],
    ).catch(() => []);
    for (const row of modes) {
      const current = marks.get(row.id) ?? emptyMarks();
      marks.set(row.id, { ...current, statusStepMode: row.status_step_mode ?? "" });
    }
    for (const row of chases) {
      const current = marks.get(row.id) ?? emptyMarks();
      const step = row.step === 1 || row.step === 2 || row.step === 3 ? row.step : 0;
      marks.set(row.id, { ...current, chaseStep: step });
    }
    const skippedDepartures = await opened.query<{ id: string; departed_at: Date | string | null }>(
      `SELECT replace(job_id, '-', '') AS id, departed_at
       FROM platform.departures
       WHERE result_text LIKE '%"skipped":true%'
         AND replace(job_id, '-', '') = ANY($1::text[])`,
      [ids],
    ).catch(() => []);
    mergeDepartSkips(marks, skippedDepartures);
  } catch {
    return marks;
  }
  return marks;
}

/** A departure row marked skipped fills a missing depart skip. An existing jobs timestamp stays. */
export function mergeDepartSkips(marks: Map<string, JobStepMarks>, rows: readonly { id: string; departed_at: Date | string | null }[]): void {
  for (const row of rows) {
    const id = compact(row.id);
    if (!id) continue;
    const current = marks.get(id) ?? emptyMarks();
    if (current.departSkippedAt) continue;
    marks.set(id, { ...current, departSkippedAt: stamp(row.departed_at) });
  }
}

function stamp(value: Date | string | null): string {
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : "";
}

/** Records a skipped chip. Nothing is sent. */
export async function recordStepSkip(input: { business: Business; jobId: string; step: SkippableStep; now?: string }): Promise<{ ok: true; at: string; status: string; sends: false } | { ok: false; message: string }> {
  const loaded = await loadJob(input.business, input.jobId);
  if (!loaded.ok) return { ok: false, message: loaded.message };
  const details = await loadIntroDetails(input.jobId);
  const plan = planStepSkip({
    step: input.step,
    status: loaded.job.status,
    quoteFirst: quoteFirstChosen(details),
    now: input.now ?? new Date().toISOString(),
  });
  if (plan.notion) {
    const wrote = await patchJob(input.jobId, plan.notion);
    if (!wrote) return { ok: false, message: "The step was not skipped. Nothing was sent." };
  }
  const saved = await saveSkip(input.jobId, plan.step, plan.at);
  if (!saved) return { ok: false, message: "The step was not skipped. Nothing was sent." };
  return { ok: true, at: plan.at, status: plan.status, sends: false };
}

export async function recordFlowSkip(input: { jobId: string; step: "depart" | "photo"; now?: string }): Promise<{ ok: true; at: string; sends: false } | { ok: false; message: string }> {
  const at = input.now ?? new Date().toISOString();
  const saved = await saveSkip(input.jobId, input.step, at);
  if (!saved) return { ok: false, message: "The step was not skipped. Nothing was sent." };
  return { ok: true, at, sends: false };
}

/** Saves the backward display choice. Completion timestamps stay. Nothing is sent. */
export async function saveStatusStepMode(jobId: string, mode: "" | "kept" | "redo"): Promise<boolean> {
  try {
    const opened = await openBillingQuery();
    if (!opened || opened.branch !== testBranchId) return false;
    await opened.query(
      `UPDATE platform.jobs SET status_step_mode = $2 WHERE replace(notion_id, '-', '') = replace($1, '-', '')`,
      [jobId, mode],
    );
    return true;
  } catch {
    return false;
  }
}

async function saveSkip(jobId: string, step: SkippableStep | "depart" | "photo", at: string): Promise<boolean> {
  try {
    const opened = await openBillingQuery();
    if (!opened || opened.branch !== testBranchId) return false;
    await ensure(opened.query);
    const column = step === "intro" ? "intro_skipped_at" : step === "sms" ? "sms_skipped_at" : step === "quote" ? "quote_skipped_at" : step === "depart" ? "depart_skipped_at" : step === "photo" ? "photo_skipped_at" : "book_skipped_at";
    await opened.query(
      `UPDATE platform.jobs SET ${column} = COALESCE(${column}, $2::timestamptz) WHERE replace(notion_id, '-', '') = replace($1, '-', '')`,
      [jobId, at],
    );
    return true;
  } catch {
    return false;
  }
}
