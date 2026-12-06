import { exactStatus } from "@/lib/job-status/edit";
import { bookedStatus, mapStatus, type BusinessId, type MainStatus } from "@/lib/job-status/map";
import { bookingSummary, type BookSlot } from "@/lib/job-status/book-slot";
import { planVisitMail, visitLabel, type JobVisit } from "@/lib/platform/jobs/visits";

export type BookingAction = "book" | "change" | "add" | "cancel";

export type ScheduleJob = {
  id: string;
  business: "emoro" | "emporo";
  address: string;
  tenant: string;
  title: string;
  status: string;
  scheduled: string;
};

/** Contacting Tenant, or a key pickup, still needs a time. */
export function needsBooking(status: string): boolean {
  return /contacting tenant/i.test(status) || /collect key|key pickup/i.test(status);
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

/** Jobs that need a time first, then booked jobs by the next visit. Search matches address or tenant. */
export function orderScheduleJobs(jobs: readonly ScheduleJob[], query = ""): ScheduleJob[] {
  const needle = query.trim().toLowerCase();
  const rows = jobs.filter((job) => {
    if (!needle) return needsBooking(job.status) || Boolean(job.scheduled.trim());
    return [job.address, job.tenant, job.title, job.status].join(" ").toLowerCase().includes(needle);
  });
  return [...rows].sort((left, right) => {
    const leftNeed = needsBooking(left.status) ? 0 : 1;
    const rightNeed = needsBooking(right.status) ? 0 : 1;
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
export const bookedVisitStatus = bookedStatus;

/** A booked time inside 联系租客 Contacting Tenant. There is no equivalent in the other stages. */
const timeBookedInStage: Partial<Record<MainStatus, string>> = {
  contacting: bookedVisitStatus,
};

/** Where to go when the last visit is cancelled, without leaving the stage. */
const needsContactInStage: Partial<Record<MainStatus, string>> = {
  contacting: chaseRestartStatus,
  quoting: "Quoting (Contacting Tenant)",
};

/**
 * The Status option this action writes, or null when the current option is not valid for this company.
 * The main stage never changes. A stage with no matching sub-status keeps the current option.
 */
export function bookingTargetStatus(business: BusinessId, action: BookingAction, visitsLeft: number, currentStatus = ""): string | null {
  const current = mapStatus(currentStatus);
  const exactCurrent = current ? exactStatus(business, current.label) : null;
  if (!current || !exactCurrent) return null;
  const cancelLast = action === "cancel" && visitsLeft === 0;
  const wanted = cancelLast ? needsContactInStage[current.main] : timeBookedInStage[current.main];
  const exactWanted = wanted ? exactStatus(business, wanted) : null;
  if (exactWanted && mapStatus(exactWanted)?.main === current.main) return exactWanted;
  return exactCurrent;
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
  business: "emoro" | "emporo";
  before: readonly JobVisit[];
  next: readonly JobVisit[];
  brand: string;
}): { to: string; cc: string; subject: string; body: string; send: boolean } | null {
  if (input.action === "cancel") {
    const body = cancelVisitEmail({ name: input.greeting, when: visitWhen(input.slot), brand: input.brand });
    return { to: input.tenantEmail.trim(), cc: "", subject: `Visit cancelled – ${input.address}`, body, send: input.notify && input.tenantEmail.includes("@") };
  }
  const update = input.action !== "book" || input.introduced;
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
