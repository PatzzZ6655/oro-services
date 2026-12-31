import { compactJobId } from "@/lib/jobs-app/schedule-sync";
import type { DeskRow } from "@/lib/jobs-app/desk-list";
import { isVacantJob, type StepJobContext } from "@/lib/jobs-app/step-library";
import { inferredStepEntries, liveStepLogs, type InferredStepFacts, type StepLogEntry } from "@/lib/jobs-app/step-log";

export type DeskStepChange = "log" | "skip" | "undo";

export type DeskLoadedJob = {
  status?: string;
  scheduled?: string;
  vacant?: boolean;
  contactParty?: string;
  firstBookingAt?: string;
  introEmailStatus?: string;
  introEmailAt?: string;
  introSkippedAt?: string;
  smsSkippedAt?: string;
  bookSkippedAt?: string;
  departedAt?: string;
  visitDepartedAt?: string;
  departSkippedAt?: string;
  completedAt?: string;
  completionEmailed?: boolean;
  keyPickupDate?: string;
  keysCollectedAt?: string;
  keysReturned?: boolean;
  keysReturnedAt?: string;
  neighbour?: string;
  title?: string;
  description?: string;
  contacts?: { email?: string; phone?: string; emailMuted?: boolean; phoneMuted?: boolean; role?: string }[];
  stepLogs?: StepLogEntry[];
};

export type DeskStepDetail = {
  job?: DeskLoadedJob;
  family?: { neighbour?: boolean; access?: string };
};

export type DeskChecklistFocus = {
  logId: string;
  stepKey: string;
};

function text(value: string | undefined): string {
  return (value ?? "").trim();
}

function quoteSent(row: Pick<DeskRow, "quote">): boolean {
  const status = text(row.quote?.docStatus).toLowerCase();
  return status.includes("sent") || status.includes("accepted");
}

function fenceJob(row: Pick<DeskRow, "title" | "description" | "quote">): boolean {
  return row.quote?.fenceQuote === true || /fence/i.test(`${row.title} ${row.description ?? ""}`);
}

/** Step-board context from a desktop list row, plus the opened job when it has loaded. */
export function deskStepJobContext(row: DeskRow, detail?: DeskStepDetail | null): StepJobContext {
  const job = detail?.job;
  const contacts = job?.contacts ?? [];
  const hasEmail = contacts.length > 0
    ? contacts.some((contact) => (contact.email ?? "").includes("@") && contact.emailMuted !== true)
    : Boolean(text(row.tenantEmail).includes("@") && row.tenantEmailMuted !== true);
  const hasPhone = contacts.length > 0
    ? contacts.some((contact) => Boolean(text(contact.phone)) && contact.phoneMuted !== true)
    : Boolean(text(row.tenantPhone) && row.tenantPhoneMuted !== true);
  const neighbourProgress = (job?.neighbour ?? "").trim();
  const neighbour = detail?.family?.neighbour === true
    || (neighbourProgress !== "" && neighbourProgress !== "none")
    || contacts.some((contact) => contact.role === "neighbour");
  return {
    jobId: row.jobId,
    business: row.business,
    status: text(job?.status) || row.status,
    vacant: job?.vacant === true || row.vacant === true || detail?.family?.access === "vacant",
    contactParty: text(job?.contactParty) || text(row.contactParty),
    neighbour,
    fence: fenceJob({ title: job?.title || row.title, description: job?.description || row.description, quote: row.quote }),
    hasEmail,
    hasPhone,
    scheduled: text(job?.scheduled) || text(row.scheduled),
    title: job?.title || row.title,
    address: row.address,
  };
}

/** Existing job columns still tick the desktop board. */
export function deskInferredFacts(row: DeskRow, detail?: DeskStepDetail | null): InferredStepFacts {
  const job = detail?.job;
  return {
    introStatus: text(job?.introEmailStatus) || text(row.introStatus),
    introAt: text(job?.introEmailAt) || text(row.introAt),
    introSkippedAt: text(job?.introSkippedAt) || text(row.introSkippedAt),
    firstBookingAt: text(job?.firstBookingAt) || text(row.firstBookingAt),
    smsSkippedAt: text(job?.smsSkippedAt) || text(row.smsSkippedAt),
    scheduled: text(job?.scheduled) || text(row.scheduled),
    bookSkippedAt: text(job?.bookSkippedAt) || text(row.bookSkippedAt),
    departedAt: text(job?.departedAt) || text(row.departedOn),
    visitDepartedAt: text(job?.visitDepartedAt) || text(row.departedOn),
    departSkippedAt: text(job?.departSkippedAt) || text(row.departSkippedAt),
    completedAt: text(job?.completedAt) || text(row.completedOn),
    completionEmailed: job?.completionEmailed === true || row.completionEmailed === true,
    keyPickupDate: text(job?.keyPickupDate) || text(row.keyPickupOn),
    keysCollectedAt: text(job?.keysCollectedAt) || text(row.keysCollectedAt),
    keysReturned: job?.keysReturned === true || row.keysReturned === true,
    keysReturnedAt: text(job?.keysReturnedAt) || text(row.keysReturnedAt),
    quoteSent: quoteSent(row),
  };
}

export function deskStepLogs(row: DeskRow, detail?: DeskStepDetail | null): StepLogEntry[] {
  if (detail?.job?.stepLogs) return detail.job.stepLogs;
  return row.stepLogs ?? [];
}

/** Current mainline or stage step when nothing has been logged yet. */
export function deskStageStepKey(job: StepJobContext, inferred: InferredStepFacts = {}): string {
  const status = text(job.status);
  if (isVacantJob(job)) {
    if (inferred.keysReturned) return "keys_returned";
    if (text(inferred.keysCollectedAt)) return "keys_collected";
    if (text(inferred.keyPickupDate) || text(job.scheduled)) return "add_to_calendar";
    return "set_key_pickup";
  }
  if (/^complete$/i.test(status) || /paid/i.test(status)) return "paid_complete";
  if (/overdue/i.test(status)) return "invoice_overdue";
  if (/invoic/i.test(status)) return "invoice_final";
  if (/after/i.test(status)) return "after_sales_feedback";
  if (/mark as job finish|finish/i.test(status) || text(inferred.completedAt)) {
    return inferred.completionEmailed ? "invoice_final" : "completion_email";
  }
  if (/in progress/i.test(status) || text(inferred.departedAt) || text(inferred.visitDepartedAt)) return "depart_sms";
  if (text(inferred.scheduled) || text(job.scheduled) || /^scheduled$/i.test(status)) return "book_1";
  if (/quot/i.test(status)) return inferred.quoteSent ? "quote_sent" : "quoting_contact_1";
  if (/contacting tenant 3/i.test(status)) return "contacting_3";
  if (/contacting tenant 2/i.test(status)) return "contacting_2";
  if (/contacting/i.test(status) || text(inferred.firstBookingAt)) return "contacting_1";
  const intro = text(inferred.introStatus).toLowerCase().replace(/\s+/g, "");
  if (intro === "sent" || intro === "alreadysent") return "first_contact_sms";
  return "intro_email";
}

/**
 * Checklist shown as soon as a desktop job is opened.
 * A just-logged step wins. Otherwise the latest live log, then the current stage.
 */
export function deskDefaultChecklist(input: {
  jobId: string;
  business: string;
  job: StepJobContext;
  logs: readonly StepLogEntry[];
  inferred?: InferredStepFacts;
  logged?: DeskChecklistFocus | null;
}): DeskChecklistFocus {
  if (input.logged?.stepKey) {
    return { logId: input.logged.logId, stepKey: input.logged.stepKey };
  }
  const owned = input.logs.filter((entry) => compactJobId(entry.jobId) === compactJobId(input.jobId) && entry.business === input.business);
  const live = liveStepLogs([...owned, ...inferredStepEntries(input.jobId, input.business, input.inferred ?? {})]);
  const latest = live[0] ?? null;
  if (latest) {
    // Inferred snapshots have no job_step_log row. Keep them suggestion-only.
    return {
      logId: latest.id.startsWith("inferred:") ? "" : latest.id,
      stepKey: latest.stepKey,
    };
  }
  return { logId: "", stepKey: deskStageStepKey(input.job, input.inferred) };
}

export function deskStepLogsFor(map: Map<string, StepLogEntry[]>, jobId: string): StepLogEntry[] {
  return map.get(compactJobId(jobId)) ?? [];
}

export function deskStampFor(map: Map<string, string>, jobId: string): string {
  return map.get(compactJobId(jobId)) ?? "";
}

export function deskStepChangeNote(change: DeskStepChange): string {
  if (change === "undo") return "Step undone.";
  if (change === "skip") return "Step skipped.";
  return "Step recorded.";
}
