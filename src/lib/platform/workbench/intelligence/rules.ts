import { deskMainOf } from "@/lib/jobs-app/desk-list";
import { jobNextView, jobStepLinks } from "@/lib/jobs-app/next-step";
import {
  hidePlaceholderTenant,
  isUrgentJob,
  officialJobStatus,
} from "@/lib/platform/workbench/job-facade";
import {
  bookingUnverified,
  calendarEventMatchesJob,
  matchEvidenceToJobs,
} from "@/lib/platform/workbench/reconcile";
import { sha256Hex } from "@/lib/platform/quotes/online/hash";
import {
  evidenceRefId,
  evidenceSnapshotHash,
  platformEvidenceId,
} from "@/lib/platform/workbench/intelligence/hash";
import type {
  IntelligenceEvidenceRef,
  IntelligenceJobInput,
  RuleEvaluation,
} from "@/lib/platform/workbench/intelligence/types";
import type { JobCoreRecord, WorkbenchEvidenceEvent } from "@/lib/platform/workbench/types";

const closedMain = new Set(["complete", "closed"]);
const contacting = /contacting tenant/i;
const chaseWaitMs = 24 * 60 * 60 * 1000;
const emergencyChaseWaitMs = 2 * 60 * 60 * 1000;

export function jobIsClosed(job: Pick<JobCoreRecord, "status">): boolean {
  const main = deskMainOf(job.status);
  if (main && closedMain.has(main)) return true;
  return /^(complete|closed|cancelled|canceled|refund|bad debt|combined)$/i.test(job.status.trim());
}

function payloadHash(event: WorkbenchEvidenceEvent): string {
  return sha256Hex(JSON.stringify({
    source: event.source,
    externalId: event.externalId,
    threadId: event.threadId,
    summary: event.summary,
    body: event.body ?? "",
    occurredAt: event.occurredAt,
  }));
}

function matchedEvidence(
  job: JobCoreRecord,
  evidence: readonly WorkbenchEvidenceEvent[],
): WorkbenchEvidenceEvent[] {
  return evidence.filter((event) => {
    if (event.business !== job.business) return false;
    const match = matchEvidenceToJobs(event, [job]);
    return match.matchStatus === "matched" && match.matchedJobId === job.jobId;
  });
}

export function collectJobEvidence(input: IntelligenceJobInput): IntelligenceEvidenceRef[] {
  const refs: IntelligenceEvidenceRef[] = [{
    id: platformEvidenceId(input.job.jobId),
    source: "platform",
    externalId: input.job.jobId,
    occurredAt: input.job.updatedAt || input.job.createdAt || input.now || "",
    summary: `Platform status ${input.job.status}`,
    payloadHash: sha256Hex(JSON.stringify({
      jobId: input.job.jobId,
      status: input.job.status,
      quoteState: input.job.quoteState ?? "",
      scheduled: input.job.scheduled ?? "",
      calendarEventId: input.job.calendarEventId ?? "",
    })),
  }];

  for (const event of matchedEvidence(input.job, input.evidence)) {
    refs.push({
      id: evidenceRefId(event.source, event.externalId),
      source: event.source,
      externalId: event.externalId,
      occurredAt: event.occurredAt,
      summary: event.summary,
      payloadHash: payloadHash(event),
    });
  }

  for (const event of input.calendarEvents) {
    if (!calendarEventMatchesJob(event, input.job)) continue;
    refs.push({
      id: evidenceRefId("calendar", event.eventId),
      source: "calendar",
      externalId: event.eventId,
      occurredAt: event.start,
      summary: event.summary,
      payloadHash: sha256Hex(JSON.stringify({
        eventId: event.eventId,
        start: event.start,
        summary: event.summary,
        address: event.address ?? "",
      })),
    });
  }

  const seen = new Set<string>();
  return refs.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function hoursSince(iso: string | undefined, now: string): number | null {
  const then = Date.parse(iso ?? "");
  const at = Date.parse(now);
  if (!Number.isFinite(then) || !Number.isFinite(at)) return null;
  return at - then;
}

function chaseDue(job: JobCoreRecord, now: string, urgent: boolean): boolean {
  if (!contacting.test(job.status) && !/time confirming/i.test(job.status)) return false;
  const elapsed = hoursSince(job.updatedAt || job.createdAt, now);
  if (elapsed == null) return false;
  return elapsed >= (urgent ? emergencyChaseWaitMs : chaseWaitMs);
}

function overdueVisit(job: JobCoreRecord, now: string): boolean {
  const scheduled = Date.parse(job.scheduled ?? "");
  const at = Date.parse(now);
  if (!Number.isFinite(scheduled) || !Number.isFinite(at)) return false;
  if (jobIsClosed(job)) return false;
  return scheduled < at && deskMainOf(job.status) !== "complete";
}

function missingSteps(job: JobCoreRecord): string[] {
  const missing: string[] = [];
  const intro = (job.introStatus ?? "").trim().toLowerCase();
  if (intro && intro !== "sent" && intro !== "queued" && intro !== "skipped") missing.push("intro");
  if (!intro && !job.emailThreadId) missing.push("intro");
  if (/quoting/i.test(job.status) && (job.quoteState === "draft" || job.quoteState === "none" || !job.quoteState)) {
    missing.push("quote");
  }
  if (/time confirming|scheduled/i.test(job.status) && !job.scheduled && !job.calendarEventId) {
    missing.push("booking");
  }
  if (deskMainOf(job.status) === "in_progress" && !job.scheduled && job.bookingConfirmed !== true) {
    missing.push("booking");
  }
  return [...new Set(missing)];
}

function nextStepLabel(job: JobCoreRecord): string {
  const view = jobNextView(
    {
      status: job.status,
      createdAt: job.createdAt,
      introStatus: job.introStatus,
      scheduled: job.scheduled,
      quoteState: job.quoteState === "draft" || job.quoteState === "sent" || job.quoteState === "accepted" || job.quoteState === "variation" || job.quoteState === "none" ? job.quoteState : "",
      invoiceState: job.invoiceState === "draft" || job.invoiceState === "sent" || job.invoiceState === "paid" || job.invoiceState === "none" ? job.invoiceState : "",
      vacant: job.vacant,
      hasTenantPhone: Boolean(job.tenantPhone.trim()) && !hidePlaceholderTenant(job.tenantName, job.tenantPhone),
      tenant: job.tenantName,
    },
    jobStepLinks({ jobId: job.jobId, business: job.business }),
  );
  return view.action?.label || view.stage || "Review job";
}

function externalEvidence(refs: readonly IntelligenceEvidenceRef[]): IntelligenceEvidenceRef[] {
  return refs.filter((item) => item.source !== "platform");
}

/**
 * Deterministic rule layer. Official platform status always wins.
 * Email or AI inference never replaces the job's manual status.
 */
export function evaluateJobRules(input: IntelligenceJobInput): RuleEvaluation {
  const now = input.now ?? new Date().toISOString();
  const inferred = input.evidence.find((event) => event.inferredStatus)?.inferredStatus ?? "";
  const officialStatus = officialJobStatus(input.job, inferred);
  const displayedStatus = officialStatus;
  const urgent = isUrgentJob(input.job);
  const closed = jobIsClosed(input.job);
  const evidence = collectJobEvidence(input);
  const evidenceIds = evidence.map((item) => item.id);
  const hash = evidenceSnapshotHash(evidence);
  const matched = matchedEvidence(input.job, input.evidence);
  const claimsBooked = matched.some((event) => event.claimsBooked === true);
  const calendarHit = input.calendarEvents.some((event) => calendarEventMatchesJob(event, input.job));
  const latestMail=[...matched].filter(e=>e.source==="gmail"&&e.direction&&e.threadId).sort((a,b)=>Date.parse(b.occurredAt)-Date.parse(a.occurredAt))[0];
  const unrepliedQuote=latestMail?.direction==="inbound"&&/\b(?:quote|quotation|estimate)\b/i.test(latestMail.summary)&&! /\b(?:request a quote|quote requested|please quote)\b/i.test(latestMail.summary);
  const unverified = claimsBooked && bookingUnverified(
    {
      source: "gmail",
      externalId: matched.find((event) => event.claimsBooked)?.externalId ?? "",
      threadId: input.job.emailThreadId ?? "",
      business: input.job.business,
      matchedJobId: input.job.jobId,
      matchStatus: "matched",
      candidateJobIds: [input.job.jobId],
      summary: "",
      occurredAt: now,
      payloadHash: "",
      claimsBooked: true,
      inferredStatus: "",
    },
    input.job,
    input.calendarEvents,
  );
  const overdue = overdueVisit(input.job, now);
  const chase = chaseDue(input.job, now, urgent);
  const introSent = matched.some(event=>event.source==="gmail"&&event.direction==="outbound"&&
    !!input.job.emailThreadId&&event.threadId===input.job.emailThreadId&&
    /\b(?:intro(?:duction)?(?: email)?|repair request|maintenance request)\b/i.test(event.summary));
  const missing = missingSteps(input.job).filter(step=>step!=="intro"||!introSent);
  const noExternal = externalEvidence(evidence).length === 0;
  const emptyEvidence = input.evidence.length === 0 && input.calendarEvents.length === 0;
  const insufficient = input.dataStale || emptyEvidence || (noExternal && !closed);

  let currentBlocker = nextStepLabel(input.job);
  let suggestedNextStep = currentBlocker;
  let confidence: RuleEvaluation["confidence"] = "medium";

  if (closed) {
    currentBlocker = "Job is closed on the platform.";
    suggestedNextStep = "No further outreach. Keep the official status.";
    confidence = "high";
  } else if (urgent) {
    currentBlocker = "Urgent safety priority is open.";
    suggestedNextStep = "Review the urgent safety job before routine follow-up.";
    confidence = "high";
  } else if (unverified) {
    currentBlocker = "Booking Unverified — email claims a booking and Calendar has no matching visit.";
    suggestedNextStep = "Confirm the visit on Calendar before chasing the tenant.";
    confidence = "high";
  } else if (unrepliedQuote) {
    currentBlocker="Latest matched email includes a quotation; no later outbound reply in the observed evidence.";
    suggestedNextStep="Review the received quote and prepare a reply for staff confirmation.";
    confidence="medium";
  } else if (introSent&&!calendarHit&&/contacting tenant|time confirming/i.test(input.job.status)) {
    currentBlocker = "Intro sent; access/booking not verified.";
    suggestedNextStep = "Review existing SMS/phone and Calendar evidence before any follow-up; do not repeat the intro.";
    confidence = "medium";
  } else if (chase) {
    currentBlocker = "Chase timer is due with no official status change.";
    suggestedNextStep = "Prepare a follow-up draft for staff review.";
    confidence = "medium";
  } else if (overdue) {
    currentBlocker = "Scheduled visit time has passed.";
    suggestedNextStep = "Check whether the visit happened, then update the official status by hand.";
    confidence = "medium";
  } else if (missing.includes("quote")) {
    currentBlocker = "Quote is still a draft.";
    suggestedNextStep = "Finish the quote draft for staff review.";
    confidence = "medium";
  } else if (missing.includes("intro")) {
    currentBlocker = "Intro step is still missing.";
    suggestedNextStep = "Send or skip the intro from the job page.";
    confidence = "medium";
  } else if (calendarHit) {
    currentBlocker = "Visit is on the calendar.";
    suggestedNextStep = nextStepLabel(input.job);
    confidence = "high";
  }

  if (insufficient) {
    currentBlocker = "待确认";
    suggestedNextStep = "待确认 — evidence is missing, empty, or stale. Confirm before acting.";
    confidence = "low";
  }

  return {
    jobId: input.job.jobId,
    business: input.job.business,
    officialStatus,
    displayedStatus,
    currentBlocker,
    suggestedNextStep,
    needsConfirmation: insufficient,
    confidence,
    evidenceIds: insufficient && evidenceIds.length === 0 ? [] : evidenceIds,
    evidence,
    evidenceSnapshotHash: hash,
    urgent,
    bookingUnverified: unverified,
    overdue,
    chaseDue: chase,
    quoteState: input.job.quoteState ?? "",
    missingSteps: missing,
    closed,
    insufficientEvidence: insufficient,
  };
}

/** Manual platform status always wins over any inferred or model status. */
export function preserveManualStatus(job: JobCoreRecord, inferredStatus = ""): string {
  return officialJobStatus(job, inferredStatus);
}
