import type { BoardLoad } from "@/lib/platform-jobs/read";
import type { SampleJob } from "@/lib/platform-jobs/sample";
import { bookingChangeLine, scheduleUpdateChangeLine } from "@/lib/platform/schedule/notice";

export type ScheduleBusiness = "emoro" | "emporo";

export type SchedulePreview = {
  id: string;
  business: ScheduleBusiness;
  address: string;
  when: string;
  booking: string;
  update: string;
  calendarTitle: string;
  calendarTime: string;
  calendarAddress: string;
  thread: string;
  example: boolean;
};

function brand(business: ScheduleBusiness): string {
  return business === "emoro" ? "Emoro Building" : "Emporo Plumbing";
}

/** First name of each tenant who has an email. More than three people become "all". */
export function scheduleGreeting(names: readonly string[]): string {
  const first = names.map((name) => name.trim().split(/\s+/)[0] ?? "").filter(Boolean);
  if (first.length === 0) return "there";
  if (first.length > 3) return "all";
  if (first.length === 3) return `${first[0]}, ${first[1]} and ${first[2]}`;
  if (first.length === 2) return `${first[0]} and ${first[1]}`;
  return first[0]!;
}

function clock(iso: string): string {
  const formatted = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(iso));
  return formatted.replace(/\s*am$/i, " AM").replace(/\s*pm$/i, " PM");
}

function longDay(iso: string): string {
  const date = new Date(iso.includes("T") ? iso : `${iso.slice(0, 10)}T00:00:00.000Z`);
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    weekday: "long",
    day: "numeric",
    month: "long",
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("weekday")} ${pick("day")} ${pick("month")}`;
}

/** Melbourne wording used by the live schedule emails. A date without a time stays a date. */
export function scheduleWhen(start: string, end: string): string {
  const trimmed = start.trim();
  if (!trimmed) return "";
  if (!trimmed.includes("T")) return longDay(trimmed);
  const begin = `${longDay(trimmed)}, ${clock(trimmed)}`;
  if (!end.trim().includes("T")) return begin;
  return `${begin} to ${clock(end)}`;
}

function letter(kind: "booking" | "update", business: ScheduleBusiness, greeting: string, address: string, when: string, changeLine: string): string {
  const visit = kind === "update"
    ? `Just a quick update: we have changed our visit to ${address} to ${when}. Sorry for any inconvenience. ${changeLine}`
    : `We have scheduled our visit to ${address} for ${when}.\n\nPlease make sure we can reach the work area. ${changeLine}`;
  return [`Hi ${greeting},`, "", visit, "", "Kind regards,", brand(business)].join("\n");
}

export function schedulePreview(input: {
  id: string;
  business: ScheduleBusiness;
  address: string;
  names: readonly string[];
  start: string;
  end: string;
  calendarEventId: string;
  emailThreadId: string;
  example?: boolean;
  now?: Date;
}): SchedulePreview {
  const address = input.address.trim() || "No address";
  const when = scheduleWhen(input.start, input.end);
  const greeting = scheduleGreeting(input.names);
  const updating = Boolean(input.calendarEventId.trim());
  const changeLine = bookingChangeLine([input.start], input.now);
  const updateLine = scheduleUpdateChangeLine([input.start], input.now);
  return {
    id: input.id,
    business: input.business,
    address,
    when,
    booking: letter("booking", input.business, greeting, address, when, changeLine),
    update: letter("update", input.business, greeting, address, when, updateLine),
    calendarTitle: `${address}_${updating ? "Schedule Updated" : "Schedule Created"}`,
    calendarTime: when,
    calendarAddress: address,
    thread: input.emailThreadId.trim()
      ? "This reply stays on this job's one email thread."
      : "This job has no email thread yet. A second thread would not be started.",
    example: Boolean(input.example),
  };
}

function melbourneDay(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (!trimmed.includes("T")) return trimmed.slice(0, 10);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Melbourne",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(trimmed));
  return parts;
}

function realName(name: string, email: string): string {
  if (!email.includes("@")) return "";
  if (/^(vacant|unknown|unknow|no name)/i.test(name.trim())) return "";
  return name.trim();
}

/** Upcoming booked jobs, soonest first. The example is only used when Notion cannot be read. */
export function bookedSchedulePreviews(load: BoardLoad, today: string): SchedulePreview[] {
  if (load.status !== "ready" || load.unreadable.some((name) => name.endsWith(" jobs"))) {
    return [schedulePreview({
      id: "example",
      business: "emoro",
      address: "Example · 6 Maple Gr, MITCHAM",
      names: ["Daniel"],
      start: "2026-12-02T02:00:00.000Z",
      end: "2026-12-02T03:00:00.000Z",
      calendarEventId: "",
      emailThreadId: "example-thread",
      example: true,
    })];
  }
  const upcoming = load.read.jobs.filter((job) => {
    const day = melbourneDay(job.scheduledStart || job.scheduledOn);
    return Boolean(day) && day >= today;
  });
  upcoming.sort((left, right) => (left.scheduledStart || left.scheduledOn).localeCompare(right.scheduledStart || right.scheduledOn));
  return upcoming.map((job) => fromJob(job));
}

function fromJob(job: SampleJob): SchedulePreview {
  return schedulePreview({
    id: job.id,
    business: job.business,
    address: job.address,
    names: [realName(job.tenantName, job.tenantEmail)].filter(Boolean),
    start: job.scheduledStart || job.scheduledOn,
    end: job.scheduledEnd || "",
    calendarEventId: job.calendarEventId || "",
    emailThreadId: job.emailThreadId || "",
  });
}
