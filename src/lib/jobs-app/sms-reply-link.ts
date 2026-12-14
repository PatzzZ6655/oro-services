import { departStepLine } from "@/lib/job-action-hints";
import { leaveBrand, leaveSms } from "@/lib/platform/leave/plan";
import { suggestTemplates } from "@/lib/sms-templates";
import { visitDepartedToday } from "@/lib/jobs-app/visit";

/** Leave opens SMS reply on this job. An empty job stays on the picker. */
export function leaveSmsReplyHref(jobId: string, business: string, stage: "" | "leave" = ""): string {
  const id = jobId.trim();
  if (!id) return "/internal/sms-reply";
  const params = new URLSearchParams();
  params.set("job", id);
  if (business === "emoro" || business === "emporo") params.set("business", business);
  if (stage === "leave") params.set("stage", "leave");
  return `/internal/sms-reply?${params.toString()}`;
}

export type DayStep = {
  depart: "none" | "recorded" | "skipped";
  departTime: string;
  leave: "none" | "recorded";
};

function melbourneClock(value: string): string {
  if (!value.includes("T") && !/\d{1,2}:\d{2}/.test(value)) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Melbourne", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
}

/** Today's departure and leave, from the stored row and the job's Departed At. */
export function dayStepFromFacts(input: { now?: Date; notionDepartedAt?: string; departedAt?: string; skipped?: boolean; leftAt?: string }): DayStep {
  const now = input.now ?? new Date();
  const stored = (input.departedAt ?? "").trim();
  const notion = (input.notionDepartedAt ?? "").trim();
  const storedToday = visitDepartedToday(stored, now);
  const notionToday = visitDepartedToday(notion, now);
  const when = storedToday ? stored : notionToday ? notion : "";
  const depart = input.skipped && (storedToday || notionToday) ? "skipped" : when ? "recorded" : "none";
  return {
    depart,
    departTime: depart === "recorded" ? melbourneClock(when) : "",
    leave: visitDepartedToday(input.leftAt ?? "", now) ? "recorded" : "none",
  };
}

export { departStepLine };

export function smsJobInProgress(status: string): boolean {
  return /^In Progress\b/.test(status.trim());
}

/**
 * What to show after a job is chosen.
 * A Leave link opens the finish texts. Every other choice, including the picker,
 * Refresh, and a job link with no stage, follows today's departure.
 */
export function smsJobDepartPrompt(input: {
  status: string;
  notionDepartedAt?: string;
  step?: DayStep | null;
  fromLeaveLink?: boolean;
  now?: Date;
}): { step: DayStep; view: "depart" | "leave"; showStatus: boolean; showSkip: boolean } {
  const step = input.step ?? dayStepFromFacts({ now: input.now, notionDepartedAt: input.notionDepartedAt ?? "" });
  const inProgress = smsJobInProgress(input.status);
  const view = input.fromLeaveLink || (inProgress && step.depart !== "none") ? "leave" : "depart";
  return {
    step,
    view,
    showStatus: true,
    showSkip: view === "depart" && inProgress && step.depart === "none",
  };
}

/** The two Leave messages already used when a visit is finished. Complete is first. */
export function leaveStageMessages(input: { name: string; business: "emoro" | "emporo" | ""; address: string }): { id: "complete" | "return"; label: string; text: string }[] {
  const business = input.business === "emporo" ? "emporo" : "emoro";
  const shared = { name: input.name, brand: leaveBrand(business), address: input.address };
  return [
    { id: "complete", label: "Job complete", text: leaveSms({ ...shared, outcome: "complete" }) },
    { id: "return", label: "Return visit needed", text: leaveSms({ ...shared, outcome: "return" }) },
  ];
}

/** The listed job for this link, or null when the id or business does not match. */
export function pickLinkedSmsJob<T extends { jobId: string; business: string }>(jobs: readonly T[], jobId: string, business: string): T | null {
  const wanted = jobId.replace(/-/g, "").toLowerCase();
  if (!wanted) return null;
  const matches = jobs.filter((job) => job.jobId.replace(/-/g, "").toLowerCase() === wanted);
  if (business === "emoro" || business === "emporo") return matches.find((job) => job.business === business) ?? null;
  return matches.length === 1 ? matches[0] : null;
}

/** The first status message, filled in when SMS reply is opened on a job. */
export function statusSmsDefault(status: string): { id: string; variant: string } | null {
  return suggestTemplates(status)[0] ?? null;
}

/** Hide the departure catch-up only after Depart was recorded or skipped. A later status does not hide it. */
export function leaveDepartCatchHidden(input: { departedAt?: string; visitDepartedAt?: string; departSkippedAt?: string }): boolean {
  return Boolean((input.departedAt ?? "").trim() || (input.visitDepartedAt ?? "").trim() || (input.departSkippedAt ?? "").trim());
}
