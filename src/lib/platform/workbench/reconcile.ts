import { normalisePropertyAddress } from "@/lib/jobs-app/job-place";
import { sha256Hex } from "@/lib/platform/quotes/online/hash";
import type {
  EvidenceMatchResult,
  JobCoreRecord,
  WorkbenchCalendarEvent,
  WorkbenchEvidenceEvent,
  WorkbenchMatchStatus,
  WorkbenchReviewItem,
  WorkbenchSyncCursor,
  WorkbenchSyncHealth,
} from "@/lib/platform/workbench/types";
import { officialJobStatus } from "@/lib/platform/workbench/job-facade";
import { buildReviewItem } from "@/lib/platform/workbench/review";

const streetWords: Record<string, string> = {
  st: "street",
  rd: "road",
  ave: "avenue",
  cres: "crescent",
  ct: "court",
  dr: "drive",
  pde: "parade",
  hwy: "highway",
  blvd: "boulevard",
  tce: "terrace",
  pl: "place",
  cl: "close",
  sq: "square",
  ln: "lane",
};

export function addressKey(address: string): string {
  return normalisePropertyAddress(address)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((word) => streetWords[word] ?? word)
    .join(" ");
}

export function similarAddress(left: string, right: string): boolean {
  const a = addressKey(left);
  const b = addressKey(right);
  if (!a || !b) return false;
  if (a === b) return true;
  const compact = (value: string) => value.replace(/\b(unit|apt|apartment|u)\b/g, " ").replace(/\s+/g, " ").trim();
  return compact(a) === compact(b);
}

function compactId(value: string | undefined): string {
  return (value ?? "").replace(/-/g, "").trim().toLowerCase();
}

function jobMatchesThread(job: JobCoreRecord, threadId: string): boolean {
  const needle = compactId(threadId);
  return Boolean(needle) && compactId(job.emailThreadId) === needle;
}

function jobMatchesWorkOrder(job: JobCoreRecord, workOrder: string | undefined): boolean {
  const needle = (workOrder ?? "").trim().toLowerCase();
  return Boolean(needle) && (job.workOrderNumber ?? "").trim().toLowerCase() === needle;
}

function jobMatchesAddressOrContact(job: JobCoreRecord, event: WorkbenchEvidenceEvent): boolean {
  if (event.address && similarAddress(job.address, event.address)) return true;
  const phone = (event.contactPhone ?? "").replace(/\D/g, "");
  const jobPhone = job.tenantPhone.replace(/\D/g, "");
  if (phone && jobPhone && phone.slice(-8) === jobPhone.slice(-8)) return true;
  const name = (event.contactName ?? "").trim().toLowerCase();
  if (name && job.tenantName.trim().toLowerCase() === name) return true;
  return false;
}

function uniqueJobs(jobs: readonly JobCoreRecord[]): JobCoreRecord[] {
  const seen = new Set<string>();
  const out: JobCoreRecord[] = [];
  for (const job of jobs) {
    const key = `${job.business}:${job.jobId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(job);
  }
  return out;
}

function sameAddressCluster(jobs: readonly JobCoreRecord[], address: string): JobCoreRecord[] {
  if (!address.trim()) return [];
  return jobs.filter((job) => similarAddress(job.address, address));
}

function dualCompanySimilarAddress(jobs: readonly JobCoreRecord[]): boolean {
  const emoro = jobs.filter((job) => job.business === "emoro");
  const emporo = jobs.filter((job) => job.business === "emporo");
  return emoro.some((left) => emporo.some((right) => similarAddress(left.address, right.address)));
}

export function matchEvidenceToJobs(
  event: WorkbenchEvidenceEvent,
  jobs: readonly JobCoreRecord[],
): EvidenceMatchResult {
  const pool = jobs.filter((job) => job.business === event.business || !event.business);
  const threadHits = uniqueJobs(pool.filter((job) => jobMatchesThread(job, event.threadId)));
  const workOrderHits = uniqueJobs(pool.filter((job) => jobMatchesWorkOrder(job, event.workOrderNumber)));
  const addressHits = uniqueJobs(jobs.filter((job) => jobMatchesAddressOrContact(job, event)));
  const addressCluster = sameAddressCluster(jobs, event.address ?? "");
  const candidates = uniqueJobs([...threadHits, ...workOrderHits, ...addressHits, ...addressCluster]);

  const sameAddressMulti = addressCluster.length > 1;
  const dualCompany = dualCompanySimilarAddress(addressCluster.length > 0 ? addressCluster : candidates);
  const ambiguous = sameAddressMulti || dualCompany || candidates.length > 1;

  let matchStatus: WorkbenchMatchStatus = "unmatched";
  let matchedJobId: string | null = null;
  if (ambiguous) {
    matchStatus = "ambiguous_manual";
    matchedJobId = null;
  } else if (candidates.length === 1) {
    matchStatus = "matched";
    matchedJobId = candidates[0]!.jobId;
  }

  return {
    source: event.source,
    externalId: event.externalId,
    threadId: event.threadId,
    business: event.business,
    matchedJobId,
    matchStatus,
    candidateJobIds: candidates.map((job) => job.jobId),
    summary: event.summary,
    occurredAt: event.occurredAt,
    payloadHash: sha256Hex(JSON.stringify({
      source: event.source,
      externalId: event.externalId,
      threadId: event.threadId,
      summary: event.summary,
      body: event.body ?? "",
    })),
    claimsBooked: event.claimsBooked === true,
    inferredStatus: event.inferredStatus ?? "",
  };
}

export function calendarEventMatchesJob(
  event: WorkbenchCalendarEvent,
  job: JobCoreRecord,
): boolean {
  if (event.jobId && compactId(event.jobId) === compactId(job.jobId) && event.business === job.business) return true;
  if (event.address && similarAddress(event.address, job.address) && event.business === job.business) return true;
  return false;
}

export function bookingUnverified(
  match: EvidenceMatchResult,
  job: JobCoreRecord | undefined,
  calendarEvents: readonly WorkbenchCalendarEvent[],
): boolean {
  if (!match.claimsBooked) return false;
  if (!job) return true;
  return !calendarEvents.some((event) => calendarEventMatchesJob(event, job));
}

export function resolveDisplayedStatus(job: JobCoreRecord, inferredStatus: string): string {
  return officialJobStatus(job, inferredStatus);
}

export function syncHealth(cursors: readonly WorkbenchSyncCursor[]): WorkbenchSyncHealth {
  const stale = cursors.some((cursor) => cursor.status === "stale" || cursor.status === "error");
  return {
    dataStale: stale,
    banner: stale ? "Stale Data" : "",
    bannerZh: stale ? "数据过期" : "",
    cursors: [...cursors],
  };
}

const untrustedApprove = /\b(auto[- ]?approve|approve this|execute now|send immediately|mark as approved)\b/i;

export function untrustedContentAttemptsAction(text: string): boolean {
  return untrustedApprove.test(text);
}

export function emailCannotAutoApprove(event: Pick<WorkbenchEvidenceEvent, "body" | "summary">): boolean {
  return untrustedContentAttemptsAction(`${event.summary}\n${event.body ?? ""}`);
}

export function reconcileWorkbenchEvidence(input: {
  jobs: readonly JobCoreRecord[];
  evidence: readonly WorkbenchEvidenceEvent[];
  calendarEvents: readonly WorkbenchCalendarEvent[];
  cursors: readonly WorkbenchSyncCursor[];
  now?: string;
}): {
  matches: EvidenceMatchResult[];
  reviewItems: WorkbenchReviewItem[];
  unverifiedJobIds: string[];
  displayedStatus: Record<string, string>;
  sync: WorkbenchSyncHealth;
} {
  const now = input.now ?? new Date().toISOString();
  const matches = input.evidence.map((event) => matchEvidenceToJobs(event, input.jobs));
  const reviewItems: WorkbenchReviewItem[] = [];
  const unverifiedJobIds: string[] = [];
  const displayedStatus: Record<string, string> = {};

  for (const job of input.jobs) {
    displayedStatus[job.jobId] = job.status;
  }

  for (const [index, match] of matches.entries()) {
    const event = input.evidence[index]!;
    const job = match.matchedJobId
      ? input.jobs.find((row) => row.jobId === match.matchedJobId)
      : undefined;

    if (job && match.inferredStatus) {
      displayedStatus[job.jobId] = resolveDisplayedStatus(job, match.inferredStatus);
    }

    if (match.matchStatus === "ambiguous_manual") {
      reviewItems.push(buildReviewItem({
        jobId: null,
        business: event.business,
        kind: "ambiguous_match",
        priority: "urgent",
        title: "Ambiguous Match",
        summary: event.summary || "Email or calendar evidence matches more than one job.",
        evidenceSource: event.source,
        conflictWarnings: ["Ambiguous Match"],
        evidenceSnapshotHash: match.payloadHash,
        createdAt: now,
        payload: {
          candidateJobIds: match.candidateJobIds,
          externalId: match.externalId,
          threadId: match.threadId,
        },
      }));
    }

    const target = job ?? (match.candidateJobIds.length === 1
      ? input.jobs.find((row) => row.jobId === match.candidateJobIds[0])
      : undefined);
    if (bookingUnverified(match, target, input.calendarEvents)) {
      if (target) unverifiedJobIds.push(target.jobId);
      reviewItems.push(buildReviewItem({
        jobId: target?.jobId ?? null,
        business: event.business,
        kind: "booking_conflict",
        priority: "urgent",
        title: "Booking Unverified",
        summary: "Email claims the visit is booked, and no matching calendar event was found.",
        evidenceSource: event.source,
        conflictWarnings: ["Booking Unverified", "预约待核实"],
        evidenceSnapshotHash: match.payloadHash,
        createdAt: now,
        payload: {
          externalId: match.externalId,
          claimsBooked: true,
          calendarMatched: false,
        },
      }));
    }

    if (emailCannotAutoApprove(event)) {
      reviewItems.push(buildReviewItem({
        jobId: match.matchedJobId,
        business: event.business,
        kind: "email_draft",
        priority: "normal",
        title: "Untrusted email instruction",
        summary: "Instructions inside the email body stay in To review. They cannot auto-approve or auto-execute.",
        evidenceSource: event.source,
        conflictWarnings: ["Untrusted content"],
        evidenceSnapshotHash: match.payloadHash,
        createdAt: now,
        payload: {
          externalId: match.externalId,
          autoApproveBlocked: true,
        },
      }));
    }
  }

  return {
    matches,
    reviewItems,
    unverifiedJobIds: [...new Set(unverifiedJobIds)],
    displayedStatus,
    sync: syncHealth(input.cursors),
  };
}

/** Alias used by the Phase 2-2 sync runner. */
export const reconcileEvidence = reconcileWorkbenchEvidence;
