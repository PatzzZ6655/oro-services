import {withMatchOptions} from "../match-options";
import {a12Enabled} from "@/lib/platform/workbench/a12/schema";
import {openA12Query} from "@/lib/platform/workbench/a12/runtime";
import {loadA12State,emptyA12State} from "@/lib/platform/workbench/a12/store";
import {a12Intelligence} from "@/lib/platform/workbench/a12/sync";
import { parseWorkbenchBusiness } from "@/lib/platform/workbench/aggregator";
import { readPlatformWorkbench } from "@/lib/platform/workbench/connectors/platform-reader";
import { lastWorkbenchSyncState } from "@/lib/platform/workbench/sync";
import { filterTrackerJobs } from "@/lib/platform/workbench/job-facade";
import { matchEvidenceToJobs, syncHealth } from "@/lib/platform/workbench/reconcile";
import { buildReviewItem, sortReviewQueue, uniqueReviewItems } from "@/lib/platform/workbench/review";
import {
  sampleWorkbenchCalendar,
  sampleWorkbenchCursors,
  sampleWorkbenchEvidence,
  sampleWorkbenchJobs,
} from "@/lib/platform/workbench/sample";
import { checkApprovalPreconditions, preconditionLabel } from "@/lib/platform/workbench/intelligence/preconditions";
import { evaluateJobRules } from "@/lib/platform/workbench/intelligence/rules";
import { summarizeJobIntelligence, type IntelligenceEnv } from "@/lib/platform/workbench/intelligence/summarizer";
import type {
  IntelligenceJobInput,
  IntelligenceReviewCheck,
  WorkbenchIntelligenceResult,
} from "@/lib/platform/workbench/intelligence/types";
import type {
  JobCoreRecord,
  WorkbenchBusinessFilter,
  WorkbenchCalendarEvent,
  WorkbenchEvidenceEvent,
  WorkbenchReviewItem,
} from "@/lib/platform/workbench/types";

export type IntelligenceRequest = {
  business?: unknown;
  jobIds?: unknown;
  executedIdempotencyKeys?: unknown;
  reviewItems?: unknown;
};

type LoadedWorkbench = {
  jobs: JobCoreRecord[];
  evidence: WorkbenchEvidenceEvent[];
  calendarEvents: WorkbenchCalendarEvent[];
  dataStale: boolean;
  business: WorkbenchBusinessFilter;
};

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean);
}

async function loadWorkbench(business: WorkbenchBusinessFilter): Promise<LoadedWorkbench> {
  const platform = await readPlatformWorkbench();
  const last = lastWorkbenchSyncState();
  if (platform.mode !== "live") {
    return {
      jobs: sampleWorkbenchJobs(),
      evidence: sampleWorkbenchEvidence(),
      calendarEvents: sampleWorkbenchCalendar(),
      dataStale: syncHealth(sampleWorkbenchCursors()).dataStale,
      business,
    };
  }
  if (last) {
    return {
      jobs: platform.jobs,
      evidence: last.evidence,
      calendarEvents: last.calendarEvents,
      dataStale: last.sources.some((chip) => chip.dataStale),
      business,
    };
  }
  return {
    jobs: platform.jobs,
    evidence: [],
    calendarEvents: [],
    dataStale: true,
    business,
  };
}

function jobInputs(loaded: LoadedWorkbench, jobIds: readonly string[], now: string): IntelligenceJobInput[] {
  const active = filterTrackerJobs(loaded.jobs, loaded.business);
  const wanted = jobIds.length > 0 ? active.filter((job) => jobIds.includes(job.jobId)) : active;
  return wanted.map((job) => ({
    job,
    evidence: loaded.evidence.filter((event) => matchEvidenceToJobs(event, loaded.jobs).matchedJobId === job.jobId),
    calendarEvents: loaded.calendarEvents,
    dataStale: loaded.dataStale,
    now,
  }));
}

function draftReviewItems(
  summaries: Awaited<ReturnType<typeof summarizeJobIntelligence>>[],
  now: string,
): WorkbenchReviewItem[] {
  return summaries.flatMap((summary) => {
    if (!summary.draft) return [];
    return [buildReviewItem({
      jobId: summary.jobId,
      business: summary.business,
      kind: summary.draft.kind,
      priority: summary.needsConfirmation ? "urgent" : "normal",
      title: summary.draft.kind === "sms_draft" ? "Manual-tap SMS draft" : "Email draft",
      summary: summary.draft.body,
      evidenceSource: "intelligence",
      evidenceSnapshotHash: summary.evidenceSnapshotHash,
      createdAt: now,
      conflictWarnings: summary.needsConfirmation ? ["待确认"] : [],
      payload: {
        previewOnly: true,
        draftVersion: 1,
        draft: summary.draft,
        evidenceIds: summary.evidenceIds,
        currentBlocker: summary.currentBlocker,
        suggestedNextStep: summary.suggestedNextStep,
        sends: false,
      },
    })];
  });
}

function asReviewItems(value: unknown): WorkbenchReviewItem[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is WorkbenchReviewItem => {
    if (!item || typeof item !== "object") return false;
    const row = item as Partial<WorkbenchReviewItem>;
    return typeof row.id === "string" && typeof row.idempotencyKey === "string" && typeof row.evidenceSnapshotHash === "string";
  });
}

/** Read-only intelligence run. Builds summaries and draft review items. Never sends. */
export async function runWorkbenchIntelligence(
  request: IntelligenceRequest,
  options: { env?: IntelligenceEnv; fetchImpl?: typeof fetch; now?: string } = {},
): Promise<WorkbenchIntelligenceResult> {
  const now = options.now ?? new Date().toISOString();
  const business = parseWorkbenchBusiness(request.business);
  if(a12Enabled()){
    const state=await openA12Query().then(q=>loadA12State(q,"oro",now)).catch(()=>emptyA12State());
    const {summaries,stale}=await a12Intelligence(state,business,now);
    const items=withMatchOptions(state.reviews.filter(i=>i.status!=="dismissed"&&(business==="all"||i.business===business)),state.jobs,state.evidence,state.matchChoices,state.cursors,now);
    const preconditions=items.map(item=>{
     const job=state.jobs.find(j=>j.jobId===item.jobId&&j.business===item.business);
     const sum=summaries.find(j=>j.jobId===item.jobId&&j.business===item.business);
     const result=stale?{ok:false as const,reasons:["Blocked: source evidence stale"]}:checkApprovalPreconditions(item,job?{jobId:job.jobId,status:job.status}:null,item.evidenceSource==="intelligence"?(sum?.evidenceSnapshotHash??""):item.evidenceSnapshotHash,[]);
     return {reviewItemId:item.id,idempotencyKey:item.idempotencyKey,result,label:preconditionLabel(result)};
    });
    return {ok:true,dryRun:true,liveSend:false,writesDatabase:false,writesExternal:false,generatedAt:now,dataStale:stale,sourceMode:"rules_only",summaries,reviewItems:items,preconditions};
  }
  const loaded = await loadWorkbench(business);
  const inputs = jobInputs(loaded, asStringArray(request.jobIds), now);
  const summaries = [];
  for (const input of inputs) {
    summaries.push(await summarizeJobIntelligence(input, { env: options.env, fetchImpl: options.fetchImpl }));
  }
  const generated = draftReviewItems(summaries, now);
  const incoming = asReviewItems(request.reviewItems);
  const reviewItems = sortReviewQueue(uniqueReviewItems([...incoming, ...generated]));
  const executed = asStringArray(request.executedIdempotencyKeys);
  const jobsById = new Map(loaded.jobs.map((job) => [job.jobId, job]));
  const hashByJob = new Map(inputs.map((input) => [input.job.jobId, evaluateJobRules(input).evidenceSnapshotHash]));

  const preconditions: IntelligenceReviewCheck[] = reviewItems.map((item) => {
    const job = item.jobId ? jobsById.get(item.jobId) ?? null : null;
    const currentHash = item.evidenceSource === "intelligence" && item.jobId
      ? (hashByJob.get(item.jobId) ?? item.evidenceSnapshotHash)
      : item.evidenceSnapshotHash;
    const result = checkApprovalPreconditions(
      item,
      job ? { jobId: job.jobId, status: job.status, draftVersion: item.draftVersion } : null,
      currentHash,
      executed,
    );
    return {
      reviewItemId: item.id,
      idempotencyKey: item.idempotencyKey,
      result,
      label: preconditionLabel(result),
    };
  });

  return {
    ok: true,
    dryRun: true,
    liveSend: false,
    writesDatabase: false,
    writesExternal: false,
    generatedAt: now,
    dataStale: loaded.dataStale,
    sourceMode: summaries.some((item) => item.sourceMode === "rules_plus_llm") ? "rules_plus_llm" : "rules_only",
    summaries,
    reviewItems,
    preconditions,
  };
}
