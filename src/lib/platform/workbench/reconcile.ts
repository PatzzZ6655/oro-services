import { normalisePropertyAddress } from "@/lib/jobs-app/job-place";
import { canonicalJson, sha256Hex } from "@/lib/platform/quotes/online/hash";
import type {
  EvidenceMatchResult,
  JobCoreRecord,
  WorkbenchCalendarEvent,
  WorkbenchEvidenceEvent,
  WorkbenchMatchStatus,
  WorkbenchMatchChoice,
  WorkbenchReviewItem,
  WorkbenchSyncCursor,
  WorkbenchSyncHealth,
} from "@/lib/platform/workbench/types";
import { isUrgentJob, officialJobStatus } from "@/lib/platform/workbench/job-facade";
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
  if (phone.length>=8 && jobPhone.length>=8 && !/^(\d)\1+$/.test(phone) && !/^(\d)\1+$/.test(jobPhone) && phone.slice(-8) === jobPhone.slice(-8)) return true;
  const name = (event.contactName ?? "").trim().toLowerCase();
  if (name && !/^(unknown|unknow|vacant|n\/?a)(?:\b|$)/i.test(name) && job.tenantName.trim().toLowerCase() === name) return true;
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
  const workOrderHits = uniqueJobs(jobs.filter((job) => jobMatchesWorkOrder(job, event.workOrderNumber)));
  const addressHits = uniqueJobs(jobs.filter((job) => jobMatchesAddressOrContact(job, event)));
  const addressCluster = sameAddressCluster(jobs, event.address ?? "");
  const boundHits=event.boundJobId?pool.filter(j=>compactId(j.jobId)===compactId(event.boundJobId)):[];
  const calendarHits=event.calendarEventId?pool.filter(j=>j.calendarEventId===event.calendarEventId):[];
  // A previously bound Gmail thread cannot hide a contradictory work order.
  // Calendar IDs remain authoritative only for the specific linked visit.
  const exactHits=uniqueJobs([...boundHits,...calendarHits,...threadHits,...workOrderHits]);
  const candidates = event.calendarEventId?uniqueJobs([...boundHits,...calendarHits]):event.boundJobId?exactHits:uniqueJobs([...exactHits,...addressHits,...addressCluster]);

  const sameAddressMulti = addressCluster.length > 1;
  const dualCompany = dualCompanySimilarAddress(addressCluster.length > 0 ? addressCluster : candidates);
  // Being the sole search result is not itself reliable proof. A weak match
  // needs a deliberate choice even when only one candidate is currently known.
  const soleWeak=candidates.length===1&&!exactHits.some(j=>j.business===candidates[0]!.business&&j.jobId===candidates[0]!.jobId);
  const ambiguous = (event.calendarEventId||event.boundJobId?false:sameAddressMulti || dualCompany) || candidates.length > 1 || candidates.some(j=>j.business!==event.business)||soleWeak;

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

/** For identifying one email, only that company's Platform and Gmail need to be fresh. */
export function matchChoiceSourcesFresh(cursors:readonly WorkbenchSyncCursor[],business:string,now:string):boolean{
 return ["platform","gmail"].every(source=>cursors.some(c=>c.source===source&&c.business===business&&c.status==="healthy"&&c.lastSuccessAt&&Number.isFinite(Date.parse(c.lastSuccessAt))&&Date.parse(now)>=Date.parse(c.lastSuccessAt)&&Date.parse(now)-Date.parse(c.lastSuccessAt)<=30*60000));
}
export function matchChoiceSourceHash(event:WorkbenchEvidenceEvent):string{
  return sha256Hex(canonicalJson(event));
}
export function matchChoiceCandidatesHash(event:WorkbenchEvidenceEvent,jobs:readonly JobCoreRecord[]):string{
  const ids=new Set(matchEvidenceToJobs(event,jobs).candidateJobIds);
  const identity=jobs.filter(j=>ids.has(j.jobId)).map(j=>({
    business:j.business,id:j.jobId,address:addressKey(j.address),title:j.title??"",workOrderNumber:j.workOrderNumber??"",
    threadId:j.emailThreadId??"",
  })).sort((a,b)=>canonicalJson(a).localeCompare(canonicalJson(b)));
  return sha256Hex(canonicalJson(identity));
}
/** A staff choice is scoped to one immutable message and exact candidate set.
 * Invalidated choices require review again even if a different unique match appears. */
export function resolvedEvidenceMatch(event:WorkbenchEvidenceEvent,jobs:readonly JobCoreRecord[],choices:readonly WorkbenchMatchChoice[]=[]):EvidenceMatchResult{
  const raw=matchEvidenceToJobs(event,jobs);
  const applicable=choices.filter(c=>c.source===event.source&&c.business===event.business&&c.externalId===event.externalId).sort((a,b)=>b.version-a.version);
  if(!applicable.length)return raw;
  const c=applicable[0]!;
  if(!Number.isSafeInteger(c.version)||c.version<1)return raw;
  const changed={...raw,matchedJobId:null,matchStatus:"ambiguous_manual" as const,choiceState:"changed" as const,choiceVersion:c.version};
  if(applicable.length>1&&applicable[1]!.version===c.version)return changed;
  if(c.reopenedAt||c.sourceHash!==matchChoiceSourceHash(event)||c.candidateHash!==matchChoiceCandidatesHash(event,jobs))return changed;
  if(c.jobId===null)return {...raw,matchedJobId:null,matchStatus:"unmatched",choiceState:"none",choiceVersion:c.version};
  const exact=jobs.filter(j=>j.jobId===c.jobId&&j.business===c.business);
  if(exact.length!==1||!raw.candidateJobIds.includes(c.jobId))return changed;
  return {...raw,matchedJobId:c.jobId,matchStatus:"matched",choiceState:"selected",choiceVersion:c.version};
}

export function calendarEventMatchesJob(
  event: WorkbenchCalendarEvent,
  job: JobCoreRecord,
): boolean {
  if(event.business!==job.business||event.verification==="unverified"||event.verification==="tentative")return false;
  if(event.jobId&&compactId(event.jobId)!==compactId(job.jobId))return false;
  if(job.calendarEventId)return event.eventId===job.calendarEventId;
  if (event.jobId) return compactId(event.jobId) === compactId(job.jobId);
  // Identical street addresses are not proof of the same unit, tenant or visit.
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
  choices?:readonly WorkbenchMatchChoice[];
  now?: string;
}): {
  matches: EvidenceMatchResult[];
  reviewItems: WorkbenchReviewItem[];
  unverifiedJobIds: string[];
  displayedStatus: Record<string, string>;
  sync: WorkbenchSyncHealth;
} {
  const now = input.now ?? new Date().toISOString();
  const matches = input.evidence.map((event) => resolvedEvidenceMatch(event, input.jobs,input.choices));
  const reviewItems: WorkbenchReviewItem[] = [];
  const unverifiedJobIds: string[] = [];
  const displayedStatus: Record<string, string> = {};

  for (const job of input.jobs) {
    displayedStatus[job.jobId] = job.status;
    displayedStatus[job.business+":"+job.jobId] = job.status;
    if(job.calendarEventId&&input.calendarEvents.some(e=>e.business===job.business&&e.eventId===job.calendarEventId&&e.verification==="unverified"))unverifiedJobIds.push(job.jobId,job.business+":"+job.jobId);
  }

  for (const [index, match] of matches.entries()) {
    const event = input.evidence[index]!;
    const job = match.matchedJobId
      ? input.jobs.find((row) => row.jobId === match.matchedJobId&&row.business===event.business)
      : undefined;

    if (job && match.inferredStatus) {
      displayedStatus[job.jobId] = resolveDisplayedStatus(job, match.inferredStatus);
      displayedStatus[job.business+":"+job.jobId] = resolveDisplayedStatus(job, match.inferredStatus);
    }

    if (match.matchStatus === "ambiguous_manual") {
      // Ambiguity itself is not a safety emergency. Keep genuine safety signals
      // urgent without promoting every shared-address invoice or routine email.
      const safety = /\b(?:urgent|emergency|gas leak|gas smell|smell of gas|electrical hazard|fire hazard|flooding|unsafe|safety)\b/i.test(`${event.summary}\n${event.body ?? ""}`) ||
        input.jobs.some(row => match.candidateJobIds.includes(row.jobId) && isUrgentJob(row));
      reviewItems.push(buildReviewItem({
        jobId: null,
        business: event.business,
        kind: "ambiguous_match",
        priority: safety ? "urgent" : "normal",
        draftVersion:(match.choiceVersion??0)+1,
        title: match.choiceState==="changed"?"Matching evidence changed — review again":match.candidateJobIds.length===1?"Possible match — verify":"Choose matching job",
        summary: event.summary || "Email or calendar evidence does not identify a single verified job.",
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

    // A plausible but unverified candidate must not inherit the evidence or
    // calendar badge. Leave the conflict unbound until confirmed.
    const target = job;
    if(match.matchStatus==="unmatched"&&match.choiceState!=="none"&&event.source==="gmail"&&event.direction==="inbound"&&/\b(?:work\s*order|maintenance request|repair request)\b/i.test(event.summary)){
      reviewItems.push(buildReviewItem({jobId:null,business:event.business,kind:"ambiguous_match",priority:"normal",title:"New work email — needs job matching",summary:event.summary,evidenceSource:"gmail",conflictWarnings:["No existing job matched; no job created"],evidenceSnapshotHash:match.payloadHash,createdAt:now,payload:{externalId:event.externalId,threadId:event.threadId,sends:false}}));
    }
    if (event.calendarStatus==="cancelled"&&job){
      unverifiedJobIds.push(job.jobId,job.business+":"+job.jobId);
      reviewItems.push(buildReviewItem({jobId:job.jobId,business:job.business,kind:"booking_conflict",priority:"urgent",title:"Calendar cancellation — review",summary:"Calendar explicitly reports cancellation of the linked visit. Confirm the platform job; no status was changed.",evidenceSource:"calendar",conflictWarnings:["Explicit cancellation; manual confirmation"],evidenceSnapshotHash:match.payloadHash,createdAt:now,payload:{externalId:match.externalId}}));
    }
    if (bookingUnverified(match, target, input.calendarEvents)) {
      if (target) unverifiedJobIds.push(target.jobId,target.business+":"+target.jobId);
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
