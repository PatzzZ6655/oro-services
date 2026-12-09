import { introBookedBody, introBookedWhen } from "@/lib/jobs-app/intro-email";
import { shadowVisitPlan } from "@/lib/job-status/keys";
import { scheduleUpdateChangeLine } from "@/lib/platform/schedule/notice";

export type VisitPlace = "" | "outdoor" | "roof";

export type JobVisit = {
  id: string;
  date: string;
  time: string;
  place: VisitPlace;
  eventId: string;
};

export type VisitStep = {
  id: string;
  change: "keep" | "insert" | "patch" | "delete";
  payload: Record<string, string> | null;
};

export type VisitMail = {
  to: string;
  cc: string;
  subject: string;
  body: string;
  sends: false;
};

const outdoorNote = "Please note we'll be working outside on this day, so you don't need to be home. If this time doesn't suit you, just reply to this email and we'll work around you.";
const roofNote = "Please note we'll be working on the roof on this day, so you don't need to be home. If this time doesn't suit you, just reply to this email and we'll work around you.";

export function cleanVisitPlace(value: string): VisitPlace {
  if (value === "outdoor" || value === "roof") return value;
  return "";
}

export function visitStamp(visit: Pick<JobVisit, "date" | "time">): string {
  const date = visit.date.trim();
  const time = visit.time.trim();
  if (!date) return "";
  return time ? `${date}T${time}` : date;
}

/** "Monday 7 Dec, 8am". A date with no clock stays a date. */
export function visitLabel(visit: Pick<JobVisit, "date" | "time">): string {
  const date = visit.date.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return introBookedWhen(visitStamp(visit));
  const noon = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 3));
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    weekday: "long",
    day: "numeric",
    month: "short",
  }).formatToParts(noon);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  const day = `${pick("weekday")} ${pick("day")} ${pick("month")}`.replace(",", "");
  const clock = visitClock(visit.time);
  return clock ? `${day}, ${clock}` : day;
}

function visitClock(time: string): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return "";
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return "";
  const suffix = hour >= 12 ? "pm" : "am";
  const hour12 = hour % 12 || 12;
  return minute === 0 ? `${hour12}${suffix}` : `${hour12}:${String(minute).padStart(2, "0")}${suffix}`;
}

export function visitPlaceNote(place: VisitPlace): string {
  if (place === "roof") return roofNote;
  if (place === "outdoor") return outdoorNote;
  return "";
}

export function visitLine(visit: JobVisit): string {
  const label = visitLabel(visit);
  const note = visitPlaceNote(visit.place);
  return note ? `${label}. ${note}` : label;
}

export function datedVisits(visits: readonly JobVisit[]): JobVisit[] {
  return visits.filter((visit) => /^\d{4}-\d{2}-\d{2}$/.test(visit.date.trim()));
}

/** The sentence inside the already-booked intro. One plain visit keeps today's wording. */
export function bookedVisitsParagraph(singleWhen: string, visits: readonly JobVisit[] = []): string {
  const rows = datedVisits(visits);
  const when = singleWhen.trim() || "[date] [time]";
  if (rows.length === 0) return `As discussed, we've booked the repair in for ${when}.`;
  if (rows.length === 1) {
    const note = visitPlaceNote(rows[0]?.place ?? "");
    return note ? `As discussed, we've booked the repair in for ${when}. ${note}` : `As discussed, we've booked the repair in for ${when}.`;
  }
  return ["As discussed, we've booked the repair in for:", "", ...rows.map(visitLine)].join("\n");
}

function sameVisit(left: JobVisit, right: JobVisit): boolean {
  return visitStamp(left) === visitStamp(right) && left.place === right.place;
}

export function planVisitSteps(input: {
  before: readonly JobVisit[];
  next: readonly JobVisit[];
  business: "emoro" | "emporo";
  address: string;
  jobId: string;
  phone: string;
}): VisitStep[] {
  const previous = new Map(datedVisits(input.before).map((visit) => [visit.id, visit]));
  const upcoming = datedVisits(input.next);
  const steps: VisitStep[] = [];
  for (const visit of upcoming) {
    const prior = previous.get(visit.id);
    previous.delete(visit.id);
    if (prior && sameVisit(prior, visit)) {
      steps.push({ id: visit.id, change: "keep", payload: null });
      continue;
    }
    const eventId = prior?.eventId || visit.eventId;
    const plan = shadowVisitPlan({
      id: input.jobId,
      business: input.business,
      address: input.address,
      date: visit.date.trim(),
      time: visit.time.trim(),
      eventId,
    });
    steps.push({
      id: visit.id,
      change: eventId.trim() ? "patch" : "insert",
      payload: { ...plan.payload, action: eventId.trim() ? "update" : "create", phone: input.phone, ...(eventId.trim() ? { event: eventId.trim() } : {}) },
    });
  }
  for (const visit of previous.values()) {
    if (!visit.eventId.trim()) {
      steps.push({ id: visit.id, change: "delete", payload: null });
      continue;
    }
    const plan = shadowVisitPlan({
      id: input.jobId,
      business: input.business,
      address: input.address,
      date: visit.date,
      time: visit.time,
      eventId: visit.eventId,
    });
    steps.push({
      id: visit.id,
      change: "delete",
      payload: { ...plan.payload, action: "delete", event: visit.eventId.trim(), phone: input.phone },
    });
  }
  return steps;
}

function brand(business: "emoro" | "emporo"): string {
  return business === "emporo" ? "Emporo Plumbing" : "Emoro Building";
}

export function scheduleUpdatedBody(input: { greeting: string; address: string; business: "emoro" | "emporo"; visits: readonly JobVisit[]; now?: Date }): string {
  const rows = datedVisits(input.visits);
  const list = rows.map(visitLine);
  const schedule = list.length > 1
    ? ["The visits are now:", "", ...list].join("\n")
    : `Just a quick update: we have changed our visit to ${input.address} to ${list[0] || "a new time"}. Sorry for any inconvenience.`;
  const lead = list.length > 1 ? `Just a quick update on our visits to ${input.address}.` : "";
  return [
    `Hi ${input.greeting},`,
    "",
    lead,
    lead ? "" : schedule,
    lead ? schedule : "",
    "",
    scheduleUpdateChangeLine(rows, input.now),
    "",
    "Kind regards,",
    brand(input.business),
  ].filter((line, index, all) => line !== "" || all[index - 1] !== "").join("\n");
}

/**
 * The first email states every visit. Later changes email the tenant only when notify is on.
 * Nothing here is sent.
 */
export function planVisitMail(input: {
  before: readonly JobVisit[];
  next: readonly JobVisit[];
  business: "emoro" | "emporo";
  address: string;
  greeting: string;
  tenantEmail: string;
  pmEmail: string;
  pmAgency?: string;
  description?: string;
  ccPm: boolean;
  notify: boolean;
  now?: Date;
}): VisitMail | null {
  const next = datedVisits(input.next);
  if (next.length === 0) return null;
  const first = datedVisits(input.before).length === 0;
  const changed = planVisitSteps({ before: input.before, next, business: input.business, address: input.address, jobId: "", phone: "" }).some((step) => step.change !== "keep");
  if (!first && (!input.notify || !changed)) return null;
  const pm = input.pmEmail.trim();
  const cc = first && pm.includes("@") ? pm : "";
  if (first) {
    const when = visitLabel(next[0]!);
    return {
      to: input.tenantEmail.trim(),
      cc,
      subject: `Repair booked at ${input.address} – ${brand(input.business)}`,
      body: introBookedBody(
        {
          business: input.business,
          brand: brand(input.business),
          address: input.address,
          pmAgency: input.pmAgency ?? "",
          desc: input.description ?? "",
          tenants: [{ name: input.greeting, email: input.tenantEmail }],
        },
        input.greeting,
        visitStamp(next[0]!),
        bookedVisitsParagraph(when, next),
        undefined,
        { visits: next, now: input.now },
      ),
      sends: false,
    };
  }
  return {
    to: input.tenantEmail.trim(),
    cc: "",
    subject: `Schedule Updated – ${input.address}`,
    body: scheduleUpdatedBody({ greeting: input.greeting, address: input.address, business: input.business, visits: next, now: input.now }),
    sends: false,
  };
}

/** Visit 1 is what scheduled_at already stores. */
export function scheduledAtFromVisits(visits: readonly JobVisit[]): string {
  const first = datedVisits(visits)[0];
  return first ? visitStamp(first) : "";
}
