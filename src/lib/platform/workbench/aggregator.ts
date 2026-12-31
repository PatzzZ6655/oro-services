import {withMatchOptions} from "./match-options";
import { isBusiness } from "@/lib/jobs-app/types";
import {
  filterTrackerJobs,
  formatMelbourneStamp,
  groupTrackerCards,
  sortTrackerCards,
  toTrackerJobCard,
} from "@/lib/platform/workbench/job-facade";
import { reconcileWorkbenchEvidence } from "@/lib/platform/workbench/reconcile";
import { sortReviewQueue, uniqueReviewItems } from "@/lib/platform/workbench/review";
import {
  sampleWorkbenchActivity,
  sampleWorkbenchCalendar,
  sampleWorkbenchCursors,
  sampleWorkbenchEvidence,
  sampleWorkbenchJobs,
  sampleWorkbenchSeedReviews,
} from "@/lib/platform/workbench/sample";
import type {
  JobCoreRecord,
  WorkbenchActivityEvent,
  WorkbenchBusinessFilter,
  WorkbenchCalendarEvent,
  WorkbenchEvidenceEvent,
  WorkbenchReviewItem,
  WorkbenchMatchChoice,
  WorkbenchSnapshot,
  WorkbenchSyncCursor,
} from "@/lib/platform/workbench/types";


export function parseWorkbenchBusiness(value: unknown): WorkbenchBusinessFilter {
  if (value === "all" || value === "" || value == null) return "all";
  return isBusiness(value) ? value : "all";
}

export function buildActivityTimeline(
  events: readonly Omit<WorkbenchActivityEvent, "occurredLabel">[],
  business: WorkbenchBusinessFilter,
): WorkbenchActivityEvent[] {
  return events
    .filter((event) => business === "all" || event.business === business)
    .map((event) => ({ ...event, occurredLabel: formatMelbourneStamp(event.occurredAt) }))
    .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt));
}

export function buildWorkbenchSnapshot(input: {
  jobs: readonly JobCoreRecord[];
  evidence: readonly WorkbenchEvidenceEvent[];
  calendarEvents: readonly WorkbenchCalendarEvent[];
  cursors: readonly WorkbenchSyncCursor[];
  seedReviews?: readonly WorkbenchReviewItem[];
  choices?:readonly WorkbenchMatchChoice[];
  activity?: readonly Omit<WorkbenchActivityEvent, "occurredLabel">[];
  business?: WorkbenchBusinessFilter;
  now?: string;
  sourceMode?: WorkbenchSnapshot["sourceMode"];
  sources?: WorkbenchSnapshot["sources"];
}): WorkbenchSnapshot {
  const now = input.now ?? new Date().toISOString();
  const business = input.business ?? "all";
  const reconciled = reconcileWorkbenchEvidence({
    jobs: input.jobs,
    evidence: input.evidence,
    calendarEvents: input.calendarEvents,
    cursors: input.cursors,
    choices:input.choices,
    now,
  });
  const unverified = new Set(reconciled.unverifiedJobIds);
  const trackerJobs = sortTrackerCards(
    filterTrackerJobs(input.jobs, business).map((job) => {
      const card = toTrackerJobCard(
        { ...job, status: reconciled.displayedStatus[job.business+":"+job.jobId] ?? job.status },
        { bookingUnverified: unverified.has(job.business+":"+job.jobId) },
      );
      return card;
    }),
  );
  const reviewItems = sortReviewQueue(
    uniqueReviewItems([...(input.seedReviews ?? []), ...reconciled.reviewItems])
      .filter((item) => business === "all" || item.business === business),
  );
  const evidenceActivity = reconciled.matches.map((match) => ({
    id: `evidence-${match.source}-${match.business}-${match.externalId}`,
    kind: "evidence" as const,
    sourceTable: "platform.workbench_evidence_events",
    jobId: match.matchedJobId,
    business: match.business,
    summary: match.summary,
    occurredAt: match.occurredAt,
  }));
  const activity = buildActivityTimeline([...(input.activity ?? []), ...evidenceActivity], business);

  return {
    ok: true,
    dryRun: true,
    liveSend: false,
    writesDatabase: false,
    generatedAt: now,
    generatedLabel: formatMelbourneStamp(now),
    business,
    dataStale: reconciled.sync.dataStale,
    staleBanner: reconciled.sync.banner,
    staleBannerZh: reconciled.sync.bannerZh,
    sourceMode: input.sourceMode ?? "sample",
    sources: input.sources ?? [
      { source: "platform", status: "sample", label: "Platform", dataStale: false, lastError: "" },
      { source: "gmail", status: "sample", label: "Gmail", dataStale: false, lastError: "" },
      { source: "calendar", status: reconciled.sync.dataStale ? "stale" : "sample", label: "Calendar", dataStale: reconciled.sync.dataStale, lastError: "" },
    ],
    sync: reconciled.sync,
    tracker: {
      groups: groupTrackerCards(trackerJobs),
      jobs: trackerJobs,
      empty: trackerJobs.length === 0,
    },
    review: {
      items: withMatchOptions(reviewItems,input.jobs,input.evidence,input.choices),
      empty: reviewItems.length === 0,
    },
    activity: {
      events: activity,
      empty: activity.length === 0,
    },
  };
}

export function sampleWorkbenchSnapshot(
  business: WorkbenchBusinessFilter = "all",
  now = "2026-12-26T02:15:00.000Z",
): WorkbenchSnapshot {
  return buildWorkbenchSnapshot({
    jobs: sampleWorkbenchJobs(),
    evidence: sampleWorkbenchEvidence(),
    calendarEvents: sampleWorkbenchCalendar(),
    cursors: sampleWorkbenchCursors(),
    seedReviews: sampleWorkbenchSeedReviews(now),
    activity: sampleWorkbenchActivity(),
    business,
    now,
  });
}
