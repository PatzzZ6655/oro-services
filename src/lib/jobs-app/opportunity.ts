import { siteUrl } from "@/lib/content";

export const opportunityMonths = [1, 2, 3, 4, 6] as const;

export type OpportunityMonth = (typeof opportunityMonths)[number];

export type OpportunityFields = {
  observed: string;
  suggested: string;
  remindOn: string;
  remindedOn: string;
  done: boolean;
  remindToken: string;
};

/** Add calendar months, keeping the day when the target month has it. */
export function addCalendarMonths(ymd: string, months: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!match || !Number.isInteger(months)) return "";
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const cursor = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0)).getUTCDate();
  const picked = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), Math.min(day, last)));
  return picked.toISOString().slice(0, 10);
}

export function opportunityRemindOn(input: { months?: number; date?: string; today: string }): string {
  const date = input.date?.trim() ?? "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  if (input.months && opportunityMonths.includes(input.months as OpportunityMonth)) return addCalendarMonths(input.today, input.months);
  return "";
}

export function opportunityDue(input: { done: boolean; remindOn: string; remindedOn: string }, today: string): boolean {
  if (input.done || !/^\d{4}-\d{2}-\d{2}$/.test(input.remindOn)) return false;
  if (input.remindOn > today) return false;
  return input.remindedOn !== input.remindOn;
}

export function sortByRemindDate<T extends { remindOn: string; savedAt: string }>(notes: T[], today: string): T[] {
  return [...notes].sort((left, right) => {
    const leftDue = left.remindOn && left.remindOn <= today ? 0 : 1;
    const rightDue = right.remindOn && right.remindOn <= today ? 0 : 1;
    if (leftDue !== rightDue) return leftDue - rightDue;
    if (left.remindOn !== right.remindOn) return left.remindOn < right.remindOn ? -1 : 1;
    return left.savedAt < right.savedAt ? 1 : left.savedAt > right.savedAt ? -1 : 0;
  });
}

export function opportunityPhotosHref(jobId: string): string {
  const id = jobId.replace(/-/g, "");
  return id ? `/jobs/photos?job=${encodeURIComponent(id)}` : "";
}

export function opportunityQuoteHref(input: { jobId: string; business: string; address: string; title: string }): string {
  if (!input.jobId || (input.business !== "emoro" && input.business !== "emporo")) return "";
  const params = new URLSearchParams({
    business: input.business,
    title: input.title,
    address: input.address,
  });
  return `/jobs/job/${encodeURIComponent(input.jobId)}/quote?${params.toString()}`;
}

export function opportunityNoteHref(id: string): string {
  return id ? `/jobs/note/list?note=${encodeURIComponent(id)}` : "/jobs/note/list";
}

export function opportunityJobHref(input: { jobId: string; business: string }): string {
  if (!input.jobId || (input.business !== "emoro" && input.business !== "emporo")) return "";
  return `/jobs/job/${encodeURIComponent(input.jobId)}?business=${encodeURIComponent(input.business)}`;
}

/** Pat-only Telegram text. It has no phone number and does not ask anyone else to be contacted. */
export function opportunityReminderText(input: {
  address: string;
  suggested: string;
  observed: string;
  jobHref: string;
  quoteHref: string;
  noteHref: string;
  photosHref: string;
}): string {
  return [
    "以后的机会",
    input.address.trim() || "（没有地址）",
    input.suggested.trim() ? `建议：${input.suggested.trim()}` : "",
    input.observed.trim() ? `看到：${input.observed.trim()}` : "",
    input.jobHref ? `工单：${input.jobHref}` : "",
    input.quoteHref ? `报价草稿：${input.quoteHref}` : "",
    input.photosHref ? `照片：${input.photosHref}` : "",
    `笔记：${input.noteHref}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function opportunityAfterAction(
  items: OpportunityFields,
  action: "done" | "snooze",
  today: string,
): OpportunityFields {
  if (action === "done") return { ...items, done: true, remindToken: "" };
  return { ...items, done: false, remindOn: addCalendarMonths(today, 1) || items.remindOn, remindedOn: "", remindToken: "" };
}

export function absoluteStaffUrl(path: string, origin = siteUrl): string {
  if (!path) return "";
  return `${origin.replace(/\/$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
}
