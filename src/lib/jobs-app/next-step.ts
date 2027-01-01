import {operationalWorkLabel,type OperationalDisplay} from "@/lib/platform/workflow/display";
import { bouncedStepLabel, skippedStepLabel } from "@/lib/intro-chip";
import { todoDepartLabel, todoLeaveLabel } from "@/lib/job-action-hints";
import { mapStatus } from "@/lib/job-status/map";
import { keptStepLabel } from "@/lib/job-action-hints";
import { stepIsAfterStatus } from "@/lib/jobs-app/status-catch-up";
import { stageLine } from "@/lib/job-status/stage";
import { visitDepartedToday } from "@/lib/jobs-app/visit";
import { contactBookingAction, contactReviewLabel } from "@/lib/jobs-app/contact-review";

/**
 * Where a job is, and the one next action.
 * Chase "no booking" uses the same 24 hour wait as chaseWaitMs. This file
 * stays free of the chase module so the Jobs screens can import it.
 */
export const stuckContactWaitMs = 24 * 60 * 60 * 1000;

import type { QuoteProgress, InvoiceProgress } from "@/lib/jobs-app/financial-progress";
export type { QuoteProgress, InvoiceProgress } from "@/lib/jobs-app/financial-progress";

export type JobStepFacts = {
  /** Only from the authenticated relational read projection. */
  operationalWorkflow?:OperationalDisplay;
  status?: string;
  createdAt?: string;
  introStatus?: string;
  introAt?: string;
  introBouncedAt?: string;
  emailThreadId?: string;
  emailMsgId?: string;
  /** True when Messages was opened, false when we know it was not. Omitted means infer from the status. */
  smsOpened?: boolean;
  smsOpenedAt?: string;
  scheduled?: string;
  departedAt?: string;
  /** Departed At on today's visit, or on the latest visit when none is today. */
  visitDepartedAt?: string;
  completedAt?: string;
  completionEmailed?: boolean;
  completionAt?: string;
  quoteState?: QuoteProgress;
  /** Intro chip Quote first. The next action after the text is Quote. */
  quoteFirst?: boolean;
  invoiceState?: InvoiceProgress;
  bookingAllowed?: boolean;
  hasTenantPhone?: boolean;
  hasTenantEmail?: boolean;
  vacant?: boolean;
  /** tenant, landlord, owner, or pm. Direct jobs use the customer or owner. */
  contactParty?: string;
  customer?: string;
  tenant?: string;
  /** How many tenants or owners will get the booking text. Group SMS is only for more than one. */
  tenantCount?: number;
  neighbourInvolved?: boolean;
  /** The Tax Invoice wizard can open. A missing flag hides that button. */
  invoiceReady?: boolean;
  introSkippedAt?: string;
  smsSkippedAt?: string;
  bookSkippedAt?: string;
  quoteSkippedAt?: string;
  chaseStep?: number;
  language?: "en" | "zh";
  /** A platform departure with no leave recorded after it. */
  openDeparture?: boolean;
  departSkippedAt?: string;
  photoSkippedAt?: string;
  /** kept marks retained checks. redo hides checks on steps after the current status. */
  statusStepMode?: string;
};

export type JobStepLinks = {
  intro: string;
  sms: string;
  book: string;
  notion: string;
  depart: string;
  leave: string;
  quote: string;
  invoice: string;
};

export type JobStepId = "intro" | "sms" | "book" | "keys" | "neighbour" | "quote" | "depart" | "photos" | "leave" | "completion" | "invoice";

export type JobChecklistItem = {
  id: JobStepId;
  label: string;
  /** The action button for this step. SMS uses the contact party and count. */
  button?: string;
  state: "done" | "next" | "later" | "skipped" | "bounced";
  when: string;
  href: string;
  skippable: boolean;
  skipped: boolean;
  kept?: boolean;
  redo?: boolean;
};

export type JobNextAction = {
  id: JobStepId;
  label: string;
  href: string;
};

export type JobNextView = {
  action: JobNextAction | null;
  items: JobChecklistItem[];
  stage: string;
  /** A paused/conflicting operational stage is guidance, never a fabricated step. */
  notice?: string;
};

/** On the Schedule page the booking form is already below the next-step card. */
export const scheduleBookAnchor = "#job-booking";

export function schedulePageNextView(view: JobNextView): JobNextView {
  const local = (href: string) => href.startsWith("/jobs/schedule") ? scheduleBookAnchor : href;
  const hideAction = view.action?.id === "sms" || view.action?.id === "book";
  return {
    ...view,
    action: hideAction ? null : view.action ? { ...view.action, href: local(view.action.href) } : null,
    items: view.items.map((item) => {
      if (item.id !== "book" && item.id !== "keys" && item.id !== "neighbour") return item;
      return { ...item, href: scheduleBookAnchor };
    }),
  };
}

const closedStatus = /^(draft|mark as job finish|complete|refund|overdued|cancelled|combined|bad debt)$/i;

function text(value: string | undefined): string {
  return (value ?? "").trim();
}

function introStatusKey(facts: JobStepFacts): string {
  return text(facts.introStatus).toLowerCase().replace(/\s+/g, "");
}

function introBounced(facts: JobStepFacts): boolean {
  if (text(facts.introBouncedAt)) return true;
  return introStatusKey(facts) === "bounced";
}

function introWasSent(facts: JobStepFacts): boolean {
  if (introBounced(facts)) return false;
  const status = introStatusKey(facts);
  if (status === "sent" || status === "queued" || status === "alreadysent") return true;
  return Boolean(text(facts.emailThreadId) || text(facts.emailMsgId));
}

/** Skipped is finished, but it is not a sent email. */
function introSkippedOnly(facts: JobStepFacts): boolean {
  if (introWasSent(facts)) return false;
  if (text(facts.introSkippedAt)) return true;
  return introStatusKey(facts) === "skipped";
}

function introDone(facts: JobStepFacts): boolean {
  return introSkippedOnly(facts) || introWasSent(facts);
}

/** A booking is a time, or a Scheduled status. Departing or finishing does not invent one. */
function booked(facts: JobStepFacts): boolean {
  if (text(facts.scheduled)) return true;
  const status = text(facts.status);
  return status === "Scheduled" || status.endsWith("(Scheduled)");
}

function smsSent(facts: JobStepFacts): boolean {
  return Boolean(text(facts.smsOpenedAt)) || facts.smsOpened === true;
}

function smsDone(facts: JobStepFacts): boolean {
  if (smsSent(facts)) return true;
  if (text(facts.smsSkippedAt)) return true;
  /** A booked job is past the booking text. The next field step is Depart. */
  if (booked(facts)) return true;
  return false;
}

function ownerParty(party: string | undefined): boolean {
  const value = text(party).toLowerCase();
  return value === "landlord" || value === "owner";
}

function namedCount(value: string | undefined): number {
  return text(value).split(",").map((part) => part.trim()).filter(Boolean).length;
}

function contactCount(facts: JobStepFacts): number {
  if (typeof facts.tenantCount === "number" && Number.isFinite(facts.tenantCount)) return Math.max(0, Math.floor(facts.tenantCount));
  const named = namedCount(facts.tenant);
  if (named > 0) return named;
  return text(facts.customer) ? 1 : 0;
}

/** Contact line for To do and Schedule. Direct jobs show the customer or owner, not "No tenant". */
export function jobContactLine(input: {
  tenant?: string;
  customer?: string;
  contactParty?: string;
  vacant?: boolean;
}): string {
  if (input.vacant) return "Vacant";
  const tenant = text(input.tenant);
  if (tenant && !/^vacant$/i.test(tenant)) return tenant;
  const customer = text(input.customer);
  if (customer) return ownerParty(input.contactParty) ? `Owner direct · ${customer}` : customer;
  return "No tenant";
}

/** Booking SMS button. Group SMS is only when more than one tenant will be texted. */
export function bookingSmsButton(facts: JobStepFacts): string {
  if (facts.vacant) return "Text PM for keys";
  const count = contactCount(facts);
  if (ownerParty(facts.contactParty)) return count > 1 ? "Text owners to book" : "Text owner to book";
  if (count > 1) return "Text tenants to book (group SMS)";
  if (count === 1 || text(facts.tenant)) return "Text tenant to book";
  return "Text customer to book";
}

function quoting(facts: JobStepFacts): boolean {
  const status = text(facts.status);
  const quote = facts.quoteState ?? "";
  return /quot|variation/i.test(status) || (quote !== "" && quote !== "none");
}

function quoteDone(facts: JobStepFacts): boolean {
  return facts.quoteState === "accepted";
}

/** A recorded departure is a Departed At time. A later status does not count. */
function departed(facts: JobStepFacts): boolean {
  return Boolean(text(facts.visitDepartedAt) || text(facts.departedAt));
}

/** A recorded leave is Completed At. Mark as Job Finish by itself is not a leave. */
function left(facts: JobStepFacts): boolean {
  return Boolean(text(facts.completedAt));
}

function workUnderway(facts: JobStepFacts): boolean {
  const main = mapStatus(text(facts.status))?.main;
  return main === "in_progress" || main === "finished" || main === "invoicing" || main === "complete";
}

function invoiceDone(facts: JobStepFacts): boolean {
  const state = facts.invoiceState ?? "";
  return state === "sent" || state === "paid";
}

function quoteRecorded(facts: JobStepFacts): boolean {
  const state = facts.quoteState ?? "";
  return state === "draft" || state === "sent" || state === "accepted" || state === "variation" || state === "review";
}

function quoteWasSkipped(facts: JobStepFacts): boolean {
  return Boolean(text(facts.quoteSkippedAt)) && !quoteRecorded(facts);
}

function quoteStep(facts: JobStepFacts, links: JobStepLinks): StepDraft {
  const filed = quoteRecorded(facts);
  const skipped = quoteWasSkipped(facts);
  return {
    id: "quote",
    label: "Quote",
    done: quoteDone(facts) || skipped,
    when: "",
    href: filed || skipped ? "" : links.quote,
    button: filed || skipped ? "" : "Quote",
    skipped,
  };
}

type StepDraft = {
  id: JobStepId;
  label: string;
  done: boolean;
  when: string;
  href: string;
  button: string;
  optional?: boolean;
  skipped?: boolean;
};

function stepsFor(facts: JobStepFacts, links: JobStepLinks): StepDraft[] {
  const steps: StepDraft[] = [];
  if (!facts.vacant && facts.hasTenantEmail !== false) {
    steps.push({
      id: "intro",
      label: "Intro email",
      done: introDone(facts),
      when: text(facts.introAt) || text(facts.introSkippedAt),
      href: links.intro,
      button: "Send intro email",
      skipped: introSkippedOnly(facts),
    });
  }
  if (facts.vacant) {
    if (links.sms) {
      const smsWasSkipped = Boolean(text(facts.smsSkippedAt)) && !smsSent(facts);
      steps.push({
        id: "sms",
        label: "Text PM for keys",
        done: smsDone(facts),
        when: text(facts.smsOpenedAt) || text(facts.smsSkippedAt),
        href: links.sms,
        button: "Text PM for keys",
        skipped: smsWasSkipped,
      });
    }
  } else if (facts.hasTenantPhone !== false && links.sms) {
    const smsWasSkipped = Boolean(text(facts.smsSkippedAt)) && !smsSent(facts);
    steps.push({
      id: "sms",
      label: "First booking text",
      done: smsDone(facts),
      when: text(facts.smsOpenedAt) || text(facts.smsSkippedAt),
      href: links.sms,
      button: bookingSmsButton(facts),
      skipped: smsWasSkipped,
    });
  }
  const quoteFirst = facts.quoteFirst === true || facts.quoteState === "sent" || facts.quoteState === "variation" || facts.quoteState === "draft";
  if ((quoting(facts) || facts.quoteFirst === true) && quoteFirst) steps.push(quoteStep(facts, links));
  const bookWasSkipped = Boolean(text(facts.bookSkippedAt)) && !text(facts.scheduled);
  steps.push({
    id: "book",
    label: "Book a time",
    done: booked(facts) || bookWasSkipped,
    when: text(facts.scheduled),
    href: links.book,
    button: "Book a time",
    skipped: bookWasSkipped,
  });
  if ((quoting(facts) || facts.quoteFirst === true) && !quoteFirst) steps.push(quoteStep(facts, links));
  if (facts.vacant) {
    steps.push({ id: "keys", label: "Collect keys", done: false, when: "", href: links.book || links.notion, button: "", optional: true });
  }
  if (facts.neighbourInvolved) {
    steps.push({ id: "neighbour", label: "Neighbour", done: false, when: "", href: links.notion, button: "", optional: true });
  }
  if (booked(facts) || departed(facts) || left(facts) || workUnderway(facts)) {
    const departSkip = Boolean(text(facts.departSkippedAt));
    steps.push({
      id: "depart",
      label: "Depart",
      done: departed(facts) || departSkip,
      when: text(facts.visitDepartedAt) || text(facts.departedAt) || text(facts.departSkippedAt),
      href: links.depart,
      button: "Depart",
      skipped: departSkip,
    });
    if (text(facts.photoSkippedAt)) {
      steps.push({
        id: "photos",
        label: "Photos",
        done: true,
        when: text(facts.photoSkippedAt),
        href: "",
        button: "",
        skipped: true,
      });
    }
    steps.push({
      id: "leave",
      label: "Leave",
      done: left(facts),
      when: text(facts.completedAt),
      href: links.leave,
      button: "Leave",
    });
  }
  if (left(facts) || facts.completionEmailed) {
    steps.push({
      id: "completion",
      label: "Completion email",
      done: facts.completionEmailed === true,
      when: text(facts.completionAt),
      href: facts.completionEmailed ? "" : links.leave,
      button: facts.completionEmailed ? "" : "Completion email",
    });
  }
  if ((left(facts) || invoiceDone(facts)) && (facts.invoiceReady || invoiceDone(facts))) {
    steps.push({
      id: "invoice",
      label: "Tax Invoice",
      done: invoiceDone(facts),
      when: "",
      href: links.invoice,
      button: "Tax Invoice",
    });
  }
  return steps;
}

/** Status is not evidence that a historical step was sent or skipped. It does
 * tell us whether offering a new first-contact action is appropriate. */
function pastInitialContact(facts: JobStepFacts): boolean {
  if (facts.vacant || facts.statusStepMode === "redo") return false;
  const status = text(facts.status);
  return /^(?:Contacting Tenant (?:[123]\b|\(Waiting\))|Time Confirming$|In Progress\b|Return Visit$)/i.test(status);
}
function contactingReviewStage(facts: JobStepFacts): boolean {
  return !facts.vacant && facts.statusStepMode !== "redo" &&
    /^Contacting Tenant (?:[123]\b|\(Waiting\))|^Time Confirming$/i.test(text(facts.status));
}
function quoteReviewStage(facts:JobStepFacts):boolean{
  const status=text(facts.status);
  return !facts.openDeparture&&(/^Variation [12]$|^Awaiting Approval$/i.test(status)||
    facts.quoteState==="review"&&mapStatus(status)?.main==="quoting");
}
function waitingWorkStage(facts: JobStepFacts): boolean {
  return /^In Progress \(Waiting\)$/i.test(text(facts.status)) && !facts.openDeparture;
}

/** One primary button, then the checklist. A step with no working link is not the button. */
export function jobNextView(facts: JobStepFacts, links: JobStepLinks): JobNextView {
  if(facts.operationalWorkflow){
    const display=facts.operationalWorkflow;
    return {action:null,items:[],stage:operationalWorkLabel(display),notice:display.nextLabel};
  }
  const steps = stepsFor(facts, links).map((step) => {
    const reopen = facts.statusStepMode === "redo" && step.done && stepIsAfterStatus(step.id, facts.status ?? "");
    return reopen ? { ...step, done: false, skipped: false, when: "" } : step;
  });
  const allOpen = steps.filter((step) => !step.done && !step.optional);
  const pastContact = pastInitialContact(facts);
  const open = pastContact ? allOpen.filter(step => step.id !== "intro" && step.id !== "sms") : allOpen;
  const contactReview = contactingReviewStage(facts) && !facts.openDeparture;
  const financialStage=mapStatus(text(facts.status))?.main;
  const quoteHeld=quoteReviewStage(facts);
  const financialReview=!facts.openDeparture&&["finished","invoicing"].includes(financialStage??"");
  const invoiceHeld=financialReview;
  // Missing historical contact/visit records must not turn a completed field
  // job into a new visit. An actual outstanding departure still takes priority.
  const financialAction=financialReview&&facts.invoiceState==="none"&&facts.invoiceReady&&links.invoice?
    {id:"invoice" as const,label:"Create Tax Invoice",href:links.invoice}:null;
  const waiting = waitingWorkStage(facts);
  const pending = waiting || quoteHeld || invoiceHeld ? undefined : contactReview ? open.find(step => step.id === "book") :
    (facts.openDeparture && (pastContact || ["in_progress","finished","invoicing"].includes(financialStage??"")) ? open.find(step => step.id === "leave") : undefined) ??
    open.find((step) => step.href && step.button) ?? open[0];
  const unverifiedBooking = pastContact && pending?.id === "book" && !booked(facts);
  const notice = quoteHeld ? "Review the quotation or variation in Documents before proceeding." : invoiceHeld ?
    facts.invoiceState==="partial"||facts.invoiceState==="review"?"Review the invoice stages and payment evidence in Documents. A stage receipt does not complete the project." :
    financialAction?"Field work is marked finished; prepare the invoice without repeating the site visit.":
    facts.invoiceState==="sent"?"Review the issued invoice and outstanding payment in Documents.":
    facts.invoiceState==="paid"?"Review the payment and job status in Documents.":
    "Review billing documents before proceeding." : waiting ? "Review work progress before booking or departing." :
    contactReview ? "Review contact attempts and confirm the next booking step. Missing history is not a reason to resend an intro." : undefined;
  const action: JobNextAction | null = invoiceHeld ? financialAction : waiting || quoteHeld ? null : contactReview && links.book ?
    { id: "book", label: "Review contact & booking", href: links.book } :
    pending && pending.href && pending.button ? { id: pending.id, label: unverifiedBooking ? "Review booking" : pending.button, href: pending.href } : null;
  return {
    action,
    ...(notice ? { notice } : {}),
    stage: stageLine(facts.status ?? "", { language: facts.language, chaseStep: facts.chaseStep }),
    items: steps.map((step) => {
      const redo = facts.statusStepMode === "redo" && !step.done && stepIsAfterStatus(step.id, facts.status ?? "");
      return {
        id: step.id,
        label: step.label,
        button: step.button,
        state: step.skipped ? "skipped" as const : step.id === "intro" && introBounced(facts) ? "bounced" as const : step.done ? "done" as const : step.id === pending?.id ? "next" as const : "later" as const,
        when: step.done && !step.skipped ? step.when : "",
        href: step.href,
        skippable: !waiting && !quoteHeld && !invoiceHeld && !step.done && (step.id === "book" || !pastContact && (step.id === "intro" || step.id === "sms")),
        skipped: step.skipped === true,
        kept: facts.statusStepMode === "kept" && step.done,
        redo,
      };
    }),
  };
}

export type TodoJob = JobStepFacts & {
  jobId: string;
  business: string;
  address: string;
  tenant: string;
  tenantPhone?: string;
  customer?: string;
  title?: string;
  native?: boolean;
  notionPageId?: string;
  /** The daily queue has no reliable tenant contact for a booking step. */
  contactReview?: boolean;
};

export type TodoRow = {
  jobId: string;
  business: string;
  address: string;
  tenant: string;
  label: string;
  href: string;
  createdAt: string;
  stage: string;
};

function createdMs(value: string | undefined, now: number): number {
  const parsed = Date.parse(text(value));
  return Number.isFinite(parsed) ? parsed : now;
}

function contactingWithoutBooking(facts: JobStepFacts, now: number): boolean {
  if (booked(facts)) return false;
  if (!/contacting tenant/i.test(text(facts.status))) return false;
  return now - createdMs(facts.createdAt, now) >= stuckContactWaitMs;
}

/** Field work that still needs Depart or Leave. Date-only bookings do not count as a late visit. */
function workStillOpen(facts: JobStepFacts): boolean {
  const status = text(facts.status);
  if (left(facts)) return false;
  return /^in progress\b/i.test(status) || status === "Return Visit";
}

/** Invoicing, finished, and closed jobs stay off To do. Aftercare can still need a visit. */
function todoClosed(status: string | undefined): boolean {
  const value = text(status);
  if (!value) return false;
  if (closedStatus.test(value)) return true;
  if (/^invoicing\b/i.test(value)) return true;
  return /invoic/i.test(value) && /complete|finish|paid/i.test(value);
}

function visitStartPast(facts: JobStepFacts, now: Date): boolean {
  const raw = text(facts.scheduled);
  if (!raw.includes("T") && !/\d{1,2}:\d{2}/.test(raw)) return false;
  const start = Date.parse(raw);
  if (!Number.isFinite(start) || start > now.getTime()) return false;
  if (text(facts.departedAt) || text(facts.visitDepartedAt) || text(facts.completedAt) || facts.openDeparture) return false;
  return visitDepartedToday(new Date(start).toISOString(), now);
}

/** Stuck jobs, newest first. A job from the last 24 hours stays on the list. */
export function jobsToDo(jobs: readonly TodoJob[], linksFor: (job: TodoJob) => JobStepLinks, now = new Date()): TodoRow[] {
  const at = now.getTime();
  const rows: TodoRow[] = [];
  for (const job of jobs) {
    if(job.operationalWorkflow){
      if(job.operationalWorkflow.needsAction){
        const view=jobNextView(job,linksFor(job));
        rows.push({jobId:job.jobId,business:job.business,address:job.address||job.title||"Job",tenant:jobContactLine(job),label:job.operationalWorkflow.nextLabel,href:`/jobs/job/${encodeURIComponent(job.jobId)}?business=${encodeURIComponent(job.business)}`,createdAt:text(job.createdAt),stage:view.stage});
      }
      continue;
    }
    const recent = at - createdMs(job.createdAt, at) <= stuckContactWaitMs;
    if (/^cancelled$/i.test(text(job.status)) && !recent) continue;
    if (todoClosed(job.status) && !/^cancelled$/i.test(text(job.status))) continue;
    if (job.openDeparture && !todoClosed(job.status)) {
      rows.push({
        jobId: job.jobId,
        business: job.business,
        address: job.address || job.title || "Job",
        tenant: jobContactLine(job),
        label: todoLeaveLabel,
        href: `/jobs/leave?job=${encodeURIComponent(job.jobId)}&business=${encodeURIComponent(job.business)}`,
        createdAt: text(job.createdAt),
        stage: stageLine(job.status ?? "", { language: job.language, chaseStep: job.chaseStep }),
      });
      continue;
    }
    if (visitStartPast(job, now) && !todoClosed(job.status) && !waitingWorkStage(job) && !contactingReviewStage(job) && !quoteReviewStage(job)) {
      rows.push({
        jobId: job.jobId,
        business: job.business,
        address: job.address || job.title || "Job",
        tenant: jobContactLine(job),
        label: todoDepartLabel,
        href: `/jobs/job/${encodeURIComponent(job.jobId)}?business=${encodeURIComponent(job.business)}`,
        createdAt: text(job.createdAt),
        stage: stageLine(job.status ?? "", { language: job.language, chaseStep: job.chaseStep }),
      });
      continue;
    }
    const view = jobNextView(job, linksFor(job));
    const stuckIntro = !introDone(job) && !job.vacant;
    const stuckSms = introDone(job) && !smsDone(job) && !booked(job) && job.hasTenantPhone !== false;
    const stuckChase = contactingWithoutBooking(job, at);
    if (!recent && !stuckIntro && !stuckSms && !stuckChase && !workStillOpen(job)) continue;
    if (!recent && closedStatus.test(text(job.status))) continue;
    rows.push({
      jobId: job.jobId,
      business: job.business,
      address: job.address || job.title || "Job",
      tenant: jobContactLine(job),
      label: job.contactReview && contactBookingAction(view.action?.id) ? contactReviewLabel : view.action?.label || (quoteReviewStage(job)?"Review quotation or variation":waitingWorkStage(job) ? "Review work progress" : text(job.status)) || "Open job",
      href: `/jobs/job/${encodeURIComponent(job.jobId)}?business=${encodeURIComponent(job.business)}`,
      createdAt: text(job.createdAt),
      stage: view.stage,
    });
  }
  return rows.sort((left, right) => createdMs(right.createdAt, at) - createdMs(left.createdAt, at));
}

/** Pat's six desktop steps. First booking text, Quote, and Tax Invoice stay off this list. */
export const deskPatStepIds = ["intro", "book", "depart", "photos", "leave", "completion"] as const;

export type DeskPatStepId = (typeof deskPatStepIds)[number];

export type DeskStepItem = {
  id: DeskPatStepId|"workflow";
  label: string;
  text: string;
  skipped: boolean;
  href: string;
  redo?: boolean;
};

function deskPatStep(id: string): id is DeskPatStepId {
  return (deskPatStepIds as readonly string[]).includes(id);
}

function deskCatchUpHref(id: DeskPatStepId, links: JobStepLinks): string {
  if (id === "intro") return links.intro;
  if (id === "book") return links.book || links.notion;
  if (id === "depart") return links.depart;
  return links.leave;
}

/** Desktop Steps column and drawer. Dates stay on the facts; the UI does not show them. */
export function deskStepItems(facts: JobStepFacts, links: JobStepLinks = jobStepLinks({ jobId: "job", business: "emoro" })): DeskStepItem[] {
  if(facts.operationalWorkflow)return [{id:"workflow",label:"Workflow",text:facts.operationalWorkflow.nextLabel,skipped:false,href:""}];
  const view = jobNextView(facts, links);
  return view.items.flatMap((item): DeskStepItem[] => {
    if (!deskPatStep(item.id)) return [];
    if (item.state === "skipped") {
      return [{ id: item.id, label: item.label, text: skippedStepLabel(item.id), skipped: true, href: item.href || deskCatchUpHref(item.id, links) }];
    }
    if (item.state === "bounced") {
      return [{ id: item.id, label: item.label, text: bouncedStepLabel(item.label), skipped: false, href: item.href || deskCatchUpHref(item.id, links) }];
    }
    if (item.state === "done") {
      return [{ id: item.id, label: item.label, text: item.kept ? `✓ ${item.label}  ${keptStepLabel}` : `✓ ${item.label}`, skipped: false, href: "" }];
    }
    if (item.redo) {
      return [{ id: item.id, label: item.label, text: item.label, skipped: false, href: item.href || deskCatchUpHref(item.id, links), redo: true }];
    }
    return [{ id: item.id, label: item.label, text: item.label, skipped: false, href: "" }];
  });
}

/** Checklist lines for the desktop details panel. A tick is a recorded step. A skip keeps its skip label. Dates stay hidden. */
export function deskStepLines(facts: JobStepFacts): string[] {
  return deskStepItems(facts).map((item) => item.text);
}

export function notionJobHref(jobId: string): string {
  const id = jobId.replace(/-/g, "").trim();
  return id ? `https://www.notion.so/${id}` : "";
}

/** A job created only in the own database gets a UUID v4. Earlier native jobs keep their Notion page id. */
export function ownDatabaseLocalId(jobId: string): boolean {
  const compact = jobId.replace(/-/g, "").toLowerCase();
  return /^[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/.test(compact);
}

/** Notion links use the mapped page, or the job's own Notion id. Only a local id with no Notion page falls back. */
export function jobNotionHref(input: { jobId: string; business: string; native?: boolean; notionPageId?: string }): string {
  const mapped = (input.notionPageId ?? "").trim();
  if (mapped) return notionJobHref(mapped);
  if (input.native && ownDatabaseLocalId(input.jobId)) {
    const jobId = encodeURIComponent(input.jobId);
    const business = encodeURIComponent(input.business);
    return jobId ? `/jobs/job/${jobId}?business=${business}` : "";
  }
  return notionJobHref(input.jobId);
}

export function jobStepLinks(input: {
  jobId: string;
  business: string;
  smsHref?: string;
  bookingAllowed?: boolean;
  native?: boolean;
  notionPageId?: string;
}): JobStepLinks {
  const jobId = encodeURIComponent(input.jobId);
  const business = encodeURIComponent(input.business);
  return {
    intro: `/jobs/job/${jobId}/intro?business=${business}`,
    sms: input.smsHref ?? "",
    book: `/jobs/schedule?job=${jobId}&business=${business}`,
    notion: jobNotionHref(input),
    depart: `/jobs/depart?job=${jobId}&business=${business}`,
    leave: `/jobs/leave?job=${jobId}`,
    quote: `/jobs/job/${jobId}/quote?business=${business}`,
    invoice: `/jobs/job/${jobId}?business=${business}&invoice=1`,
  };
}
