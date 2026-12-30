import { calendarViewEnabled } from "@/lib/jobs-app/calendar-feed";
import { departReminderMinutes } from "@/lib/jobs-app/calendar-phase2";
import { melbourneDateTime } from "@/lib/platform/calendar/zone";
import { planAction } from "@/lib/platform/automations/actions";
import { addHours, calendarEventAction, scheduleEventBody } from "@/lib/platform/automations/flows";
import { chaseWindow, melbourneHour } from "@/lib/job-status/chase-shared";
import {
  collectKeyEmail,
  keyReturnedEmail,
  landlordChaseEmail,
  landlordChaseSms,
  landlordUnreachableEmail,
  type ThreadDraft,
} from "@/lib/job-status/copy";
import { finishStatus } from "@/lib/job-status/map";

/** Approved, and the key is still to be collected. */
export const collectPendingStatus = "In Progress (Collect Key)";
/** The key is in hand. Work can start. */
export const collectedStatus = "In Progress";
export const returnKeyStatus = "In Progress (Return Key)";

/** Emoro has this option. Emporo does not, so a pause there uses plain In Progress. */
export const emoroWaitingStatus = "In Progress (Waiting)";
export const emporoWaitingStatus = "In Progress";
export const resumeWorkStatus = "In Progress";

/** No follow-up date: remind 14 days after the pause, then every 14 days until Resume. */
export const waitingFollowUpMs = 14 * 24 * 60 * 60 * 1000;

export function waitingStatus(business: string): string {
  return business === "emporo" ? emporoWaitingStatus : emoroWaitingStatus;
}

export function shouldResume(statusNow: string, statusAtPause: string): boolean {
  const now = statusNow.trim();
  const then = statusAtPause.trim();
  return Boolean(now && then && now !== then);
}

function followUpReached(date: string, time: string, now: Date): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) return false;
  const stamp = melbourneStamp(now);
  const clock = time.trim();
  if (!clock) return stamp >= `${date.trim()}T18:00`;
  if (!clockLabel(clock)) return false;
  return stamp >= `${date.trim()}T${clock.padStart(5, "0")}`;
}

/**
 * A chosen date resumes the reminder at that time, or at 18:00 when no time was set.
 * After it has fired once, and when no date was set, the reminder repeats every 14 days.
 */
export function waitingFollowUpDue(input: { pausedAt: string; followDate?: string; followTime?: string; lastRemindedAt?: string }, now = new Date()): boolean {
  if (!chaseWindow(now)) return false;
  const paused = Date.parse(input.pausedAt);
  if (!Number.isFinite(paused)) return false;
  const reminded = Date.parse(input.lastRemindedAt ?? "");
  const hasReminded = Number.isFinite(reminded);
  const date = input.followDate?.trim() ?? "";
  if (date) {
    if (!followUpReached(date, input.followTime ?? "", now)) return false;
    if (!hasReminded) return true;
    return now.getTime() - reminded >= waitingFollowUpMs;
  }
  const anchor = hasReminded ? reminded : paused;
  return now.getTime() - anchor >= waitingFollowUpMs;
}

export const waitingButtonLabel = "PM 让等 / Waiting";
export const resumeButtonLabel = "可以开工 / Resume";

/** Not added to vercel.json. Hobby allows one cron a day, and Pat has not approved this. */
/** Vercel Hobby only allows a daily cron. Do not put this in vercel.json. */
export const proposedHourlyChaseCron = {
  path: "/api/platform/chase/check",
  schedule: "0 * * * *",
  timezone: "Australia/Melbourne",
  enabled: false as const,
  hobby: "Vercel Hobby allows only daily cron jobs. This schedule would fail the deploy.",
  openClaw: "TZ=Australia/Melbourne cron '0 * * * *' curl -fsS -H \"Authorization: Bearer $CRON_SECRET\" https://www.orosvc.com/api/platform/chase/check",
};

export type KeyFlow = "collect" | "return";

export function nextCalendarDate(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!match) return "";
  const stamp = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  stamp.setUTCDate(stamp.getUTCDate() + 1);
  return stamp.toISOString().slice(0, 10);
}

export function clockLabel(time: string): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return "";
  const hour = Number(match[1]);
  const minute = match[2];
  if (hour > 23 || Number(minute) > 59) return "";
  const suffix = hour >= 12 ? "pm" : "am";
  const twelve = hour % 12 || 12;
  return `${twelve}:${minute} ${suffix}`;
}

/** "Friday 5 December", or that plus "at 9:00 am" when a time was chosen. */
export function visitWhenLabel(date: string, time: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!match) return "";
  const noon = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 3));
  const formatted = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", weekday: "long", day: "numeric", month: "long" }).format(noon);
  const day = formatted.replace(",", "");
  const clock = clockLabel(time);
  return clock ? `${day} at ${clock}` : day;
}

function melbourneStamp(now: Date): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function melbourneDate(now: Date): string {
  return melbourneStamp(now).slice(0, 10);
}

/**
 * A timed visit is due once that Melbourne clock time has passed.
 * A date-only visit is due at 18:00 Melbourne on that date.
 * Both stay inside 08:00–20:59.
 */
export function keyAskDue(date: string, time: string, now = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date.trim()) || !chaseWindow(now)) return false;
  const clock = time.trim();
  if (!clock) return melbourneDate(now) === date.trim() && melbourneHour(now) >= 18;
  if (!clockLabel(clock)) return false;
  return melbourneStamp(now) >= `${date.trim()}T${clock.padStart(5, "0")}`;
}

export type VisitPlan = {
  created: false;
  executed: false;
  allDay: boolean;
  summary: string;
  payload: Record<string, string>;
};

/** Shadow calendar plan. Same calendar, colour, and title as the schedule flow. Nothing is written to Google. */
export function shadowVisitPlan(input: {
  id: string;
  business: "emoro" | "emporo";
  address: string;
  date: string;
  time: string;
  eventId?: string;
  contactName?: string;
  contactPhone?: string;
}): VisitPlan {
  const allDay = !input.time.trim();
  const start = allDay ? input.date.trim() : melbourneDateTime(input.date, input.time.trim().padStart(5, "0"));
  const end = allDay ? nextCalendarDate(input.date) : addHours(start, 1);
  const description = scheduleEventBody({
    id: input.id,
    address: input.address,
    tenants: [],
    contactName: input.contactName ?? "",
    contactPhone: input.contactPhone ?? "",
    jobDescription: "",
    priority: "",
  });
  const planned = planAction(calendarEventAction({
    business: input.business,
    address: input.address.trim(),
    start,
    end,
    eventId: input.eventId ?? "",
    description,
    allDay,
  }));
  const depart = departReminderMinutes(input.eventId ?? "", calendarViewEnabled());
  if (depart) planned.payload.departMinutes = depart;
  if (!planned.payload.location) planned.payload.location = input.address.trim();
  return { created: false, executed: planned.executed, allDay, summary: planned.payload.summary ?? "", payload: planned.payload };
}

export function collectKeyDraft(input: { address: string; date: string; time: string; brand: string; subject: string; threadId: string; pmEmail: string; reschedule: boolean }): ThreadDraft {
  return collectKeyEmail({ ...input, whenLabel: visitWhenLabel(input.date, input.time) });
}

export function returnKeyDraft(input: { address: string; brand: string; subject: string; threadId: string; pmEmail: string }): ThreadDraft {
  return keyReturnedEmail(input);
}

export function landlordThird(input: {
  name: string;
  phone: string;
  email: string;
  brand: string;
  address: string;
  agency?: string;
  subject: string;
  threadId: string;
  pmEmail: string;
}): { to: "landlord" | "pm"; draft: ThreadDraft; call: string; nextStatus: string } {
  if (input.email.includes("@")) {
    return {
      to: "landlord",
      draft: landlordChaseEmail({ ...input, to: input.email }),
      call: "",
      nextStatus: "Contacting Tenant 3 Cc PM",
    };
  }
  return {
    to: "pm",
    draft: landlordUnreachableEmail(input),
    call: `请打电话给房东\n${input.name.trim() || "房东"}\n${input.phone.trim() || "（没有电话）"}`,
    nextStatus: "Contacting Tenant 3 Cc PM",
  };
}

export function landlordSms(step: 1 | 2, input: { name: string; brand: string; address: string; agency?: string }): string {
  return landlordChaseSms(step, input);
}

export type KeyReminderRow = {
  id: string;
  flow: string;
  whenDate: string;
  whenTime: string;
  askedAt: string;
  stoppedAt: string;
};

export function keyReminderDue(row: KeyReminderRow & { paused?: boolean }, now = new Date()): boolean {
  if (row.paused || row.stoppedAt.trim() || row.askedAt.trim()) return false;
  if (row.flow !== "collect" && row.flow !== "return") return false;
  return keyAskDue(row.whenDate, row.whenTime, now);
}

export function vacantAskDue(input: { contactState: string; status: string; alreadyAsked: boolean; paused?: boolean }): boolean {
  if (input.paused || input.alreadyAsked) return false;
  if (input.contactState !== "vacant_key_pickup") return false;
  const status = input.status.trim();
  return status === "New Work Order" || status === "Draft" || status === "";
}

export function returnPromptDue(input: { status: string; contactState: string; keysReturned: boolean; alreadyAsked: boolean; paused?: boolean }): boolean {
  if (input.paused || input.alreadyAsked || input.keysReturned) return false;
  if (input.contactState !== "vacant_key_pickup") return false;
  return input.status.trim() === finishStatus;
}

export function keyYesStatus(flow: KeyFlow): string {
  return flow === "collect" ? collectedStatus : finishStatus;
}

export function keyPendingStatus(flow: KeyFlow): string {
  return flow === "collect" ? collectPendingStatus : returnKeyStatus;
}

export function vacantKeyboard(id: string, secret: string, sign: (prefix: string, id: string, secret: string) => string) {
  return {
    inline_keyboard: [[
      { text: "收钥匙", callback_data: sign("kc", id, secret) },
      { text: "联系房东", callback_data: sign("kl", id, secret) },
    ], [
      { text: waitingButtonLabel, callback_data: sign("kw", id, secret) },
    ]],
  };
}

export function keyCheckKeyboard(id: string, secret: string, sign: (prefix: string, id: string, secret: string) => string, returned: boolean) {
  return {
    inline_keyboard: [[
      { text: returned ? "还了" : "拿到了", callback_data: sign("ky", id, secret) },
      { text: "还没有", callback_data: sign("kn", id, secret) },
      { text: "改时间", callback_data: sign("kt", id, secret) },
    ], [
      { text: waitingButtonLabel, callback_data: sign("kw", id, secret) },
    ]],
  };
}

export function resumeKeyboard(id: string, secret: string, sign: (prefix: string, id: string, secret: string) => string) {
  return { inline_keyboard: [[{ text: resumeButtonLabel, callback_data: sign("kr", id, secret) }]] };
}

export function keyCheckText(input: { flow: KeyFlow; address: string; whenLabel: string }): string {
  const title = input.flow === "return" ? "钥匙还了吗？" : "钥匙拿到了吗？";
  return [title, input.address.trim() || "（没有地址）", input.whenLabel].filter(Boolean).join("\n");
}
