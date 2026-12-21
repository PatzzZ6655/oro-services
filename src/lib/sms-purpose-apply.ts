import type { JobRecord } from "@/lib/jobs-app/job-record";
import type { Business } from "@/lib/jobs-app/types";
import { exactStatus } from "@/lib/job-status/edit";
import type { ChaseStep } from "@/lib/job-status/chase";
import { isSmsPurposeId, planSmsPurpose, smsPurposeLabel, smsPurposeNone, smsPurposeSuccessLabel } from "@/lib/sms-purpose";

export type SmsPurposeApplyResult = {
  ok: boolean;
  status: number;
  message: string;
  jobStatus?: string;
  purpose?: string;
  statusStepMode?: "kept";
  sends: false;
};

export type SmsPurposeApplyDeps = {
  loadJob: (business: Business, jobId: string) => Promise<{ ok: true; job: JobRecord } | { ok: false; status: number; message: string }>;
  patchJob: (jobId: string, properties: Record<string, unknown>) => Promise<boolean>;
  rememberStatus: (business: Business, jobId: string, from: string, to: string) => Promise<void>;
  recordChase: (input: { job: JobRecord; business: Business; step: ChaseStep; status: string }) => Promise<void>;
  recordAfterSales: (input: { job: JobRecord; business: Business; at: string }) => Promise<{ ok: boolean; message: string }>;
  saveStepMode: (jobId: string, mode: "kept") => Promise<boolean>;
  now: () => string;
};

/** Status-only: /sms never reopens checklist steps, even on a rollback. */
export const smsPurposeStepMode = "kept" as const;

/** Apply a confirmed SMS purpose. Nothing is sent. After-sales never rewrites Status. Status writes stay status-only. */
export async function applySmsPurpose(
  input: { business: Business; jobId: string; purpose: string },
  deps: SmsPurposeApplyDeps,
): Promise<SmsPurposeApplyResult> {
  if (!isSmsPurposeId(input.purpose) || input.purpose === smsPurposeNone) {
    return { ok: false, status: 400, message: "Choose a job update, or leave the status unchanged.", sends: false };
  }
  const loaded = await deps.loadJob(input.business, input.jobId);
  if (!loaded.ok) return { ok: false, status: loaded.status, message: loaded.message, sends: false };
  const plan = planSmsPurpose(input.purpose, loaded.job.status);
  if (!plan || plan.kind === "none") return { ok: false, status: 400, message: "That SMS purpose is not recognised.", sends: false };

  if (plan.kind === "after-sales") {
    const recorded = await deps.recordAfterSales({ job: loaded.job, business: input.business, at: deps.now() });
    if (!recorded.ok) return { ok: false, status: 502, message: recorded.message, sends: false };
    return {
      ok: true,
      status: 200,
      message: recorded.message,
      jobStatus: loaded.job.status,
      purpose: input.purpose,
      sends: false,
    };
  }

  const next = exactStatus(input.business, plan.status);
  if (!next) return { ok: false, status: 400, message: "That status is not a Notion option for this company.", sends: false };
  const wrote = await deps.patchJob(input.jobId, { Status: { select: { name: next } } });
  if (!wrote) return { ok: false, status: 502, message: "The status could not be saved.", sends: false };
  await deps.rememberStatus(input.business, input.jobId, loaded.job.status, next);
  await deps.saveStepMode(input.jobId, smsPurposeStepMode);
  if (plan.chaseStep) await deps.recordChase({ job: loaded.job, business: input.business, step: plan.chaseStep, status: loaded.job.status });
  return {
    ok: true,
    status: 200,
    message: smsPurposeSuccessLabel(input.purpose, next),
    jobStatus: next,
    purpose: smsPurposeLabel(input.purpose),
    statusStepMode: smsPurposeStepMode,
    sends: false,
  };
}
