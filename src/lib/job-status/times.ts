import type { ThreadDraft } from "@/lib/job-status/copy";
import { smtpReplyHeader } from "@/lib/platform/gmail-ids";
import { collectKeyDraft, shadowVisitPlan, visitWhenLabel, type VisitPlan } from "@/lib/job-status/keys";

/** Platform columns. Work time stays in scheduled_at. Calendar does not write these back. */
export type TimeKind = "work" | "collect" | "return" | "waiting";

export type JobClock = {
  work: string;
  collectDate: string;
  collectTime: string;
  returnDate: string;
  returnTime: string;
  waitingDate: string;
  waitingTime: string;
  workEventId: string;
  collectEventId: string;
  returnEventId: string;
  waitingEventId: string;
};

export function splitStamp(value: string): { date: string; time: string } {
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/.exec(value.trim());
  if (!match) return { date: "", time: "" };
  return { date: match[1] ?? "", time: match[2] ?? "" };
}

export function joinStamp(date: string, time: string): string {
  const day = date.trim();
  const clock = time.trim();
  if (!day) return "";
  return clock ? `${day}T${clock}` : day;
}

function slot(kind: TimeKind, clock: JobClock): { date: string; time: string; eventId: string } {
  if (kind === "work") {
    const split = splitStamp(clock.work);
    return { ...split, eventId: clock.workEventId };
  }
  if (kind === "collect") return { date: clock.collectDate, time: clock.collectTime, eventId: clock.collectEventId };
  if (kind === "return") return { date: clock.returnDate, time: clock.returnTime, eventId: clock.returnEventId };
  return { date: clock.waitingDate, time: clock.waitingTime, eventId: clock.waitingEventId };
}

export function reminderMove(before: string, after: string): "keep" | "move" | "cancel" {
  if (before.trim() === after.trim()) return "keep";
  return after.trim() ? "move" : "cancel";
}

function replySubject(subject: string): string {
  const trimmed = subject.trim();
  return trimmed.toLowerCase().startsWith("re:") ? trimmed : `Re: ${trimmed}`;
}

function draft(input: { to: string; cc: string; subject: string; threadId: string; body: string }): ThreadDraft {
  return {
    to: input.to.trim(),
    cc: input.cc.trim(),
    subject: replySubject(input.subject),
    inReplyTo: smtpReplyHeader(input.threadId),
    references: smtpReplyHeader(input.threadId),
    body: input.body,
    sends: false,
  };
}

export function rescheduleDraft(input: {
  kind: TimeKind;
  before: string;
  address: string;
  date: string;
  time: string;
  subject: string;
  threadId: string;
  pmEmail: string;
  tenantEmail: string;
  brand: string;
}): ThreadDraft | null {
  if (input.kind === "waiting" || !input.date.trim()) return null;
  const when = visitWhenLabel(input.date, input.time);
  if (!when) return null;
  const reschedule = input.before.trim().length > 0;
  const brand = input.brand.trim();
  if (input.kind === "collect") {
    return collectKeyDraft({
      address: input.address,
      date: input.date,
      time: input.time,
      brand,
      subject: input.subject,
      threadId: input.threadId,
      pmEmail: input.pmEmail,
      reschedule,
    });
  }
  const close = `Kind regards,\n${brand}`;
  const body = input.kind === "return"
    ? `Hi,\n\nWe'll return the key for ${input.address.trim()} on ${when}.\n\n${close}`
    : `Hi,\n\nThe visit for ${input.address.trim()} is now on ${when}. Please reply if another time suits better.\n\n${close}`;
  const tenant = input.tenantEmail.includes("@") ? input.tenantEmail.trim() : "";
  const pm = input.pmEmail.includes("@") ? input.pmEmail.trim() : "";
  if (input.kind === "work" && tenant) return draft({ to: tenant, cc: pm, subject: input.subject, threadId: input.threadId, body });
  if (!pm && !tenant) return draft({ to: "", cc: "", subject: input.subject, threadId: input.threadId, body });
  return draft({ to: pm || tenant, cc: "", subject: input.subject, threadId: input.threadId, body });
}

export type TimeSync = {
  kind: TimeKind;
  before: string;
  after: string;
  effect: "keep" | "move" | "cancel";
  calendar: VisitPlan | null;
  eventId: string;
  draft: ThreadDraft | null;
  sends: false;
  writesNotion: false;
};

/** One plan for a changed job time. Google is not called. */
export function syncJobTime(input: {
  kind: TimeKind;
  before: JobClock;
  next: JobClock;
  jobId: string;
  business: "emoro" | "emporo";
  address: string;
  subject: string;
  threadId: string;
  pmEmail: string;
  tenantEmail: string;
  contactName?: string;
  contactPhone?: string;
}): TimeSync {
  const previous = slot(input.kind, input.before);
  const upcoming = slot(input.kind, input.next);
  const before = joinStamp(previous.date, previous.time);
  const after = joinStamp(upcoming.date, upcoming.time);
  const effect = reminderMove(before, after);
  const eventId = previous.eventId.startsWith("shadow-") ? "" : previous.eventId.trim();
  const calendar = upcoming.date
    ? shadowVisitPlan({
      id: input.jobId,
      business: input.business,
      address: input.address,
      date: upcoming.date,
      time: upcoming.time,
      eventId,
      contactName: input.contactName,
      contactPhone: input.contactPhone,
    })
    : null;
  return {
    kind: input.kind,
    before,
    after,
    effect,
    calendar,
    eventId,
    draft: effect === "keep" ? null : rescheduleDraft({
      kind: input.kind,
      before,
      address: input.address,
      date: upcoming.date,
      time: upcoming.time,
      subject: input.subject,
      threadId: input.threadId,
      pmEmail: input.pmEmail,
      tenantEmail: input.tenantEmail,
      brand: input.business === "emporo" ? "Emporo Plumbing" : "Emoro Building",
    }),
    sends: false,
    writesNotion: false,
  };
}
