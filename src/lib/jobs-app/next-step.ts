import { stageLine } from "@/lib/job-status/stage";

/**
 * Where a job is, and the one next action.
 * Chase "no booking" uses the same 24 hour wait as chaseWaitMs. This file
 * stays free of the chase module so the Jobs screens can import it.
 */
export const stuckContactWaitMs = 24 * 60 * 60 * 1000;

export type QuoteProgress = "" | "none" | "draft" | "sent" | "accepted" | "variation";
export type InvoiceProgress = "" | "none" | "draft" | "sent" | "paid";

export type JobStepFacts = {
  status?: string;
  createdAt?: string;
  introStatus?: string;
  introAt?: string;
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
  neighbourInvolved?: boolean;
  /** The Tax Invoice wizard can open. A missing flag hides that button. */
  invoiceReady?: boolean;
  introSkippedAt?: string;
  smsSkippedAt?: string;
  bookSkippedAt?: string;
  chaseStep?: number;
  language?: "en" | "zh";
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

export type JobStepId = "intro" | "sms" | "book" | "keys" | "neighbour" | "quote" | "depart" | "leave" | "completion" | "invoice";

export type JobChecklistItem = {
  id: JobStepId;
  label: string;
  state: "done" | "next" | "later" | "skipped";
  when: string;
  href: string;
  skippable: boolean;
  skipped: boolean;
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
};

const closedStatus = /^(draft|mark as job finish|complete|refund|overdued|cancelled|combined|bad debt)$/i;

function text(value: string | undefined): string {
  return (value ?? "").trim();
}

function introStatusKey(facts: JobStepFacts): string {
  return text(facts.introStatus).toLowerCase().replace(/\s+/g, "");
}

function introWasSent(facts: JobStepFacts): boolean {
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
  if (introSkippedOnly(facts) || introWasSent(facts)) return true;
  if (text(facts.introStatus)) return false;
  return contactMoved(text(facts.status)) || booked(facts);
}

function booked(facts: JobStepFacts): boolean {
  if (text(facts.scheduled)) return true;
  const status = text(facts.status);
  if (status === "Scheduled" || status.endsWith("(Scheduled)")) return true;
  return onTheTools(status) || left(facts) || Boolean(text(facts.visitDepartedAt));
}

function contactMoved(status: string): boolean {
  const name = status.trim();
  if (!name || /^new work order$/i.test(name)) return false;
  if (/^contacting tenant 0$/i.test(name)) return false;
  if (/^quoting( \(contacting tenant\))?$/i.test(name)) return false;
  return true;
}

function smsDone(facts: JobStepFacts): boolean {
  if (text(facts.smsSkippedAt)) return true;
  if (text(facts.smsOpenedAt)) return true;
  if (facts.smsOpened === true) return true;
  if (facts.smsOpened === false) return false;
  return contactMoved(text(facts.status)) || booked(facts);
}

function quoting(facts: JobStepFacts): boolean {
  const status = text(facts.status);
  const quote = facts.quoteState ?? "";
  return /quot|variation/i.test(status) || (quote !== "" && quote !== "none");
}

function quoteDone(facts: JobStepFacts): boolean {
  return facts.quoteState === "accepted";
}

function onTheTools(status: string): boolean {
  return /^in progress/i.test(status) && !/contacting|time confirming|scheduled/i.test(status);
}

/** A hand-set In Progress status is not a departure. The visit Departed At is. */
function departed(facts: JobStepFacts): boolean {
  if (text(facts.visitDepartedAt)) return true;
  return left(facts);
}

function left(facts: JobStepFacts): boolean {
  if (text(facts.completedAt)) return true;
  const status = text(facts.status);
  return /^(complete|mark as job finish)$/i.test(status) || /^aftercare/i.test(status);
}

function invoiceDone(facts: JobStepFacts): boolean {
  const state = facts.invoiceState ?? "";
  return state === "sent" || state === "paid";
}

function quoteStep(facts: JobStepFacts, links: JobStepLinks): StepDraft {
  const filed = facts.quoteState === "sent" || facts.quoteState === "variation" || facts.quoteState === "draft" || facts.quoteState === "accepted";
  return {
    id: "quote",
    label: "Quote",
    done: quoteDone(facts),
    when: "",
    href: filed ? "" : links.quote,
    button: filed ? "" : "Quote",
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
  if (!facts.vacant) {
    steps.push({
      id: "intro",
      label: "Intro email",
      done: introDone(facts),
      when: text(facts.introAt) || text(facts.introSkippedAt),
      href: links.intro,
      button: "Send intro email",
      skipped: introSkippedOnly(facts),
    });
    if (facts.hasTenantPhone !== false && links.sms) {
      steps.push({
        id: "sms",
        label: "First booking text",
        done: smsDone(facts),
        when: text(facts.smsOpenedAt) || text(facts.smsSkippedAt),
        href: links.sms,
        button: "Text tenants to book (group SMS)",
      });
    }
  }
  const quoteFirst = facts.quoteFirst === true || facts.quoteState === "sent" || facts.quoteState === "variation" || facts.quoteState === "draft";
  if ((quoting(facts) || facts.quoteFirst === true) && quoteFirst) steps.push(quoteStep(facts, links));
  const canBookHere = facts.bookingAllowed !== false && Boolean(links.book);
  const bookWasSkipped = Boolean(text(facts.bookSkippedAt)) && !text(facts.scheduled);
  steps.push({
    id: "book",
    label: "Book a time",
    done: booked(facts) || bookWasSkipped,
    when: text(facts.scheduled),
    href: canBookHere ? links.book : links.notion,
    button: canBookHere ? "Book a time" : "Book the time in Notion",
    skipped: bookWasSkipped,
  });
  if ((quoting(facts) || facts.quoteFirst === true) && !quoteFirst) steps.push(quoteStep(facts, links));
  if (facts.vacant) {
    steps.push({ id: "keys", label: "Collect keys", done: false, when: "", href: links.book || links.notion, button: "", optional: true });
  }
  if (facts.neighbourInvolved) {
    steps.push({ id: "neighbour", label: "Neighbour", done: false, when: "", href: links.notion, button: "", optional: true });
  }
  if (booked(facts) || departed(facts) || left(facts)) {
    steps.push({
      id: "depart",
      label: "Depart",
      done: departed(facts),
      when: text(facts.visitDepartedAt) || text(facts.departedAt),
      href: links.depart,
      button: "Depart",
    });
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

/** One primary button, then the checklist. A step with no working link is not the button. */
export function jobNextView(facts: JobStepFacts, links: JobStepLinks): JobNextView {
  const steps = stepsFor(facts, links);
  const open = steps.filter((step) => !step.done && !step.optional);
  const pending = open.find((step) => step.href && step.button) ?? open[0];
  const action = pending && pending.href && pending.button ? { id: pending.id, label: pending.button, href: pending.href } : null;
  return {
    action,
    stage: stageLine(facts.status ?? "", { language: facts.language, chaseStep: facts.chaseStep }),
    items: steps.map((step) => ({
      id: step.id,
      label: step.label,
      state: step.skipped ? "skipped" : step.done ? "done" : step.id === pending?.id ? "next" : "later",
      when: step.done && !step.skipped ? step.when : "",
      href: step.href,
      skippable: !step.done && (step.id === "intro" || step.id === "sms" || step.id === "book"),
      skipped: step.skipped === true,
    })),
  };
}

export type TodoJob = JobStepFacts & {
  jobId: string;
  business: string;
  address: string;
  tenant: string;
  title?: string;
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

/** Stuck jobs, newest first. A job from the last 24 hours stays on the list. */
export function jobsToDo(jobs: readonly TodoJob[], linksFor: (job: TodoJob) => JobStepLinks, now = new Date()): TodoRow[] {
  const at = now.getTime();
  const rows: TodoRow[] = [];
  for (const job of jobs) {
    const recent = at - createdMs(job.createdAt, at) <= stuckContactWaitMs;
    if (/^cancelled$/i.test(text(job.status)) && !recent) continue;
    const view = jobNextView(job, linksFor(job));
    const stuckIntro = !introDone(job) && !job.vacant;
    const stuckSms = introDone(job) && !smsDone(job) && !booked(job) && job.hasTenantPhone !== false;
    const stuckChase = contactingWithoutBooking(job, at);
    if (!recent && !stuckIntro && !stuckSms && !stuckChase) continue;
    if (!recent && closedStatus.test(text(job.status))) continue;
    rows.push({
      jobId: job.jobId,
      business: job.business,
      address: job.address || job.title || "Job",
      tenant: job.tenant,
      label: view.action?.label || text(job.status) || "Open job",
      href: `/jobs/job/${encodeURIComponent(job.jobId)}?business=${encodeURIComponent(job.business)}`,
      createdAt: text(job.createdAt),
      stage: view.stage,
    });
  }
  return rows.sort((left, right) => createdMs(right.createdAt, at) - createdMs(left.createdAt, at));
}

export function notionJobHref(jobId: string): string {
  const id = jobId.replace(/-/g, "").trim();
  return id ? `https://www.notion.so/${id}` : "";
}

export function jobStepLinks(input: {
  jobId: string;
  business: string;
  smsHref?: string;
  bookingAllowed?: boolean;
}): JobStepLinks {
  const jobId = encodeURIComponent(input.jobId);
  const business = encodeURIComponent(input.business);
  return {
    intro: `/jobs/job/${jobId}/intro?business=${business}`,
    sms: input.smsHref ?? "",
    book: input.bookingAllowed === false ? "" : `/jobs/schedule?job=${jobId}&business=${business}`,
    notion: notionJobHref(input.jobId),
    depart: `/jobs/depart?job=${jobId}&business=${business}`,
    leave: `/jobs/leave?job=${jobId}`,
    quote: `/jobs/job/${jobId}/quote?business=${business}`,
    invoice: `/jobs/job/${jobId}?business=${business}&invoice=1`,
  };
}
