import { exactStatus } from "@/lib/job-status/edit";
import { mapStatus, type BusinessId, type MainStatus } from "@/lib/job-status/map";
import { bookingSummary, type BookSlot } from "@/lib/job-status/book-slot";
import { planVisitMail, visitLabel, type JobVisit } from "@/lib/platform/jobs/visits";
import { cleanVisitFor, neighbourScheduleEmail, type VisitFor } from "@/lib/job-status/visit-for-choice";

export type BookingAction = "book" | "change" | "add" | "cancel";

export type ScheduleJob = {
  id: string;
  business: "emoro" | "emporo";
  address: string;
  tenant: string;
  customer?: string;
  title: string;
  status: string;
  scheduled: string;
  emergency?: boolean;
  contactParty?: string;
  vacant?: boolean;
};

/** Reached, but no time locked. A Scheduled status already has a time. */
export function needsBooking(status: string): boolean {
  const name = status.trim();
  if (name === "Time Confirming" || name.endsWith("(Time Confirming)")) return true;
  if (name === "Scheduled" || name.endsWith("(Scheduled)")) return false;
  return /contacting tenant/i.test(name) || /collect key|key pickup/i.test(name);
}

/** Unique candidate can be inferred; multiple or a stale explicit identity
 * require selection. Never silently fall back to the first visit. */
export function selectUniqueVisit<T extends {id:string}>(visits:readonly T[], requested:string, matches:(stored:string,wanted:string)=>boolean=(a,b)=>a===b):T|undefined {
  const wanted=requested.trim();
  const candidates=visits.filter(v=>Boolean(v.id.trim())&&(!wanted||matches(v.id,wanted)));
  return candidates.length===1&& (wanted||visits.length===1) ? candidates[0] : undefined;
}

export function bookingActions(hasVisit: boolean): BookingAction[] {
  return hasVisit ? ["change", "add", "cancel"] : ["book"];
}

export function actionLabel(action: BookingAction): string {
  if (action === "book") return "Book a time";
  if (action === "change") return "Change time";
  if (action === "add") return "Add visit";
  return "Cancel booking";
}

const openForTime = new Set<MainStatus>(["new", "contacting", "quoting", "in_progress"]);

/**
 * The schedule list keeps a job that still needs a time, or one that already has a time.
 * Complete, Closed, finished, and invoicing jobs with no time stay off that list.
 */
export function schedulePanelOffer(status: string, scheduled: string): "book" | "change" | "" {
  const when = scheduled.trim();
  if (!awaitingTime({ status, scheduled: when }) && !when) return "";
  return when ? "change" : "book";
}

/** No visit time yet, and the job is still being arranged or done. Closed and invoicing jobs stay off this list. */
export function awaitingTime(job: { status: string; scheduled: string }): boolean {
  if (job.scheduled.trim() || job.status.trim() === "Draft") return false;
  if (needsBooking(job.status)) return true;
  const mapped = mapStatus(job.status);
  return Boolean(mapped && openForTime.has(mapped.main));
}

/** Jobs that need a time first, then booked jobs by the next visit. Search matches address or tenant. */
export function orderScheduleJobs(jobs: readonly ScheduleJob[], query = ""): ScheduleJob[] {
  const needle = query.trim().toLowerCase();
  const rows = jobs.filter((job) => {
    const listed = awaitingTime(job) || Boolean(job.scheduled.trim());
    if (!needle) return listed;
    const hay = [job.address, job.tenant, job.title, job.status].join(" ").toLowerCase();
    return listed && hay.includes(needle);
  });
  return [...rows].sort((left, right) => {
    const leftHot = left.emergency ? 0 : 1;
    const rightHot = right.emergency ? 0 : 1;
    if (leftHot !== rightHot) return leftHot - rightHot;
    const leftNeed = awaitingTime(left) ? 0 : 1;
    const rightNeed = awaitingTime(right) ? 0 : 1;
    if (leftNeed !== rightNeed) return leftNeed - rightNeed;
    if (leftNeed === 1 || rightNeed === 1) {
      const byTime = left.scheduled.localeCompare(right.scheduled);
      if (byTime !== 0) return byTime;
    }
    return left.address.localeCompare(right.address);
  });
}

export function scheduleHref(jobId: string, business = "", token = ""): string {
  const params = new URLSearchParams();
  if (jobId) params.set("job", jobId);
  if (business === "emoro" || business === "emporo") params.set("business", business);
  if (token) params.set("t", token);
  const query = params.toString();
  return query ? `/jobs/schedule?${query}` : "/jobs/schedule";
}

export const chaseRestartStatus = "Contacting Tenant 0";
export const chaseRestartStep = 0;

type StageSteps = { chase: readonly string[]; reached: string; scheduled: string; plain?: string };

/** The three booking steps. Other options in the same stage stay as they are. */
const stageSteps: Partial<Record<MainStatus, StageSteps>> = {
  contacting: {
    chase: ["Contacting Tenant 0", "Contacting Tenant 1", "Contacting Tenant 2", "Contacting Tenant 3 Cc PM"],
    reached: "Time Confirming",
    scheduled: "Scheduled",
  },
  quoting: {
    chase: ["Quoting (Contacting Tenant)"],
    reached: "Quoting (Time Confirming)",
    scheduled: "Quoting (Scheduled)",
    plain: "Quoting",
  },
  in_progress: {
    chase: ["In Progress (Contacting Tenant)"],
    reached: "In Progress (Time Confirming)",
    scheduled: "In Progress (Scheduled)",
    plain: "In Progress",
  },
  complete: {
    chase: ["Aftercare (Contacting Tenant)"],
    reached: "Aftercare (Time Confirming)",
    scheduled: "Aftercare (Scheduled)",
    plain: "Aftercare",
  },
};

function stepsFor(status: string): { steps: StageSteps; exact: string; main: MainStatus } | null {
  const current = mapStatus(status);
  if (!current) return null;
  const steps = stageSteps[current.main];
  if (!steps) return null;
  return { steps, exact: current.label, main: current.main };
}

function onBookingStep(exact: string, steps: StageSteps): boolean {
  return exact === steps.reached || exact === steps.scheduled || exact === steps.plain || steps.chase.includes(exact);
}

/**
 * The Status option this action writes, or null when the current option is not valid for this company.
 * Book, change, add, and cancel while a visit remains write that stage's Scheduled option.
 * Cancelling the last visit writes that stage's Time Confirming option. Other options stay put.
 */
export function bookingTargetStatus(business: BusinessId, action: BookingAction, visitsLeft: number, currentStatus = ""): string | null {
  const current = mapStatus(currentStatus);
  const exactCurrent = current ? exactStatus(business, current.label) : null;
  if (!current || !exactCurrent) return null;
  const found = stepsFor(exactCurrent);
  if (!found || !onBookingStep(exactCurrent, found.steps)) return exactCurrent;
  const cancelLast = action === "cancel" && visitsLeft === 0;
  const wanted = cancelLast ? found.steps.reached : found.steps.scheduled;
  const exactWanted = exactStatus(business, wanted);
  if (exactWanted && mapStatus(exactWanted)?.main === found.main) return exactWanted;
  return exactCurrent;
}

/** A reply moves the chase step to Time Confirming. A locked time is not a reply. */
export function replyTargetStatus(business: BusinessId, currentStatus = ""): string | null {
  const exactCurrent = exactStatus(business, currentStatus);
  const found = exactCurrent ? stepsFor(exactCurrent) : null;
  if (!exactCurrent || !found) return null;
  if (exactCurrent === found.steps.reached) return exactCurrent;
  if (found.steps.chase.includes(exactCurrent) || exactCurrent === found.steps.plain) {
    const wanted = exactStatus(business, found.steps.reached);
    if (wanted && mapStatus(wanted)?.main === found.main) return wanted;
  }
  return null;
}

export function cancelVisitEmail(input: { name: string; when: string; brand: string }): string {
  const name = input.name.trim() || "there";
  const when = input.when.trim() || "that day";
  const brand = input.brand.trim() || "ORO";
  return `Hi ${name}, just letting you know we've cancelled the visit on ${when}. We'll be in touch to find another time that works for you. Thanks, Pat - ${brand}`;
}

export function visitWhen(slot: BookSlot): string {
  return bookingSummary(slot).replace(/^Booking: /, "");
}

/**
 * First booking emails the tenant and CCs the property manager.
 * After that, including a new time after a cancel, the tenant is the only recipient.
 * Notify stays off until Pat turns it on.
 */
export function bookingMail(input: {
  action: BookingAction;
  introduced: boolean;
  notify: boolean;
  slot: BookSlot;
  address: string;
  greeting: string;
  tenantEmail: string;
  pmEmail: string;
  emergency?: boolean;
  business: "emoro" | "emporo";
  before: readonly JobVisit[];
  next: readonly JobVisit[];
  brand: string;
  audience?: VisitFor;
  neighbourEmail?: string;
  mentionTenant?: boolean;
}): { to: string; cc: string; subject: string; body: string; send: boolean } | null {
  const audience = cleanVisitFor(input.audience);
  if (audience === "none") return { to: "", cc: "", subject: "", body: "", send: false };
  if (audience === "neighbour") {
    const to = (input.neighbourEmail ?? "").trim();
    const cancelled = input.action === "cancel";
    return {
      to,
      cc: "",
      subject: cancelled ? `Visit cancelled – ${input.address}` : `Visit booked at ${input.address} – ${input.brand}`,
      body: neighbourScheduleEmail({
        address: input.address,
        when: visitWhen(input.slot),
        tenantName: input.greeting,
        mention: input.mentionTenant === true,
        brand: input.brand,
        cancelled,
      }),
      send: to.includes("@"),
    };
  }
  if (input.action === "cancel") {
    const body = cancelVisitEmail({ name: input.greeting, when: visitWhen(input.slot), brand: input.brand });
    return { to: input.tenantEmail.trim(), cc: "", subject: `Visit cancelled – ${input.address}`, body, send: input.notify && input.tenantEmail.includes("@") };
  }
  const update = input.action !== "book" || input.introduced;
  if (input.emergency) {
    const tenant = input.tenantEmail.trim();
    const pm = input.pmEmail.trim();
    const to = tenant.includes("@") ? tenant : pm;
    const cc = tenant.includes("@") && pm.includes("@") ? pm : "";
    const mail = planVisitMail({
      before: update ? (input.before.length > 0 ? input.before : [{ id: "visit-1", date: input.slot.date, time: "", place: "", eventId: "kept" }]) : [],
      next: input.next.length > 0 ? input.next : [{ id: "visit-1", date: input.slot.date, time: clockTime(input.slot.time), place: "", eventId: "" }],
      business: input.business,
      address: input.address,
      greeting: input.greeting,
      tenantEmail: to,
      pmEmail: cc,
      ccPm: cc.includes("@"),
      notify: true,
    });
    if (!mail) return null;
    return { to: mail.to, cc: mail.cc, subject: mail.subject, body: mail.body, send: input.notify && mail.to.includes("@") };
  }
  const mail = planVisitMail({
    before: update ? (input.before.length > 0 ? input.before : [{ id: "visit-1", date: input.slot.date, time: "", place: "", eventId: "kept" }]) : [],
    next: input.next.length > 0 ? input.next : [{ id: "visit-1", date: input.slot.date, time: clockTime(input.slot.time), place: "", eventId: "" }],
    business: input.business,
    address: input.address,
    greeting: input.greeting,
    tenantEmail: input.tenantEmail,
    pmEmail: input.pmEmail,
    ccPm: !update,
    notify: true,
  });
  if (!mail) return null;
  return { to: mail.to, cc: update ? "" : mail.cc, subject: mail.subject, body: mail.body, send: input.notify && mail.to.includes("@") };
}

function clockTime(time: string): string {
  return /^\d{2}:\d{2}$/.test(time) ? time : "";
}

export function scheduleLine(slot: { date: string; time: string }): string {
  if (!slot.date) return "";
  const visit = { date: slot.date, time: clockTime(slot.time) };
  const label = visitLabel(visit);
  if (slot.time === "morning") return `${label}, Morning`;
  if (slot.time === "afternoon") return `${label}, Afternoon`;
  return label;
}
