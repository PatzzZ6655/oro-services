import { melbourneDateTime } from "@/lib/platform/calendar/zone";
import { scheduleGreeting, scheduleWhen } from "@/lib/platform/schedule/preview";
import { bookingChangeLine, scheduleUpdateChangeLine } from "@/lib/platform/schedule/notice";
import { isTestJob } from "@/lib/platform/test-job";
import { neighbourTenantLine, scheduleTestCopy, scheduleTestInbox, type VisitFor } from "@/lib/job-status/visit-for-choice";

export type ScheduleCompany = "emoro" | "emporo";

/** Fields a real job would need on the Notion job. They are not created here. */
export const scheduleChoiceFields = {
  audience: "Schedule audience",
  neighbourEmail: "Schedule neighbour email",
  mentionTenant: "Schedule mention tenant",
} as const;

export function scheduleBrand(business: ScheduleCompany): string {
  return business === "emporo" ? "Emporo Plumbing" : "Emoro Building";
}

export function scheduleCompanyInbox(business: ScheduleCompany): string {
  return business === "emporo" ? "info.emporo@orosvc.com" : "info.emoro@orosvc.com";
}

/** Melbourne YYYY-MM-DD HH:mm, matching the Schedule Key formula. */
export function melbourneScheduleStamp(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const zoned = /[zZ]|[+-]\d{2}:?\d{2}$/.test(trimmed);
  const naive = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(trimmed);
  if (!naive) return "";
  if (!zoned && !naive[4]) return `${naive[1]}-${naive[2]}-${naive[3]} 00:00`;
  const instant = zoned ? new Date(trimmed) : new Date(melbourneDateTime(`${naive[1]}-${naive[2]}-${naive[3]}`, `${naive[4]}:${naive[5]}`));
  if (Number.isNaN(instant.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Melbourne",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  const hour = pick("hour") === "24" ? "00" : pick("hour");
  return `${pick("year")}-${pick("month")}-${pick("day")} ${hour}:${pick("minute")}`;
}

/** Schedule Key: start|end. Empty when there is no start. */
export function scheduleKey(start: string, end = ""): string {
  const begin = melbourneScheduleStamp(start);
  if (!begin) return "";
  return `${begin}|${melbourneScheduleStamp(end)}`;
}

export function lastScheduleEmailedProperty(key: string): Record<string, unknown> | null {
  const text = key.trim().slice(0, 1900);
  if (!text) return null;
  return { "Last Schedule Emailed": { rich_text: [{ type: "text", text: { content: text } }] } };
}

function companyLetter(input: {
  kind: "booking" | "update";
  business: ScheduleCompany;
  greeting: string;
  address: string;
  when: string;
  now?: Date;
  start: string;
}): string {
  const change = input.kind === "update" ? scheduleUpdateChangeLine([input.start], input.now) : bookingChangeLine([input.start], input.now);
  const visit = input.kind === "update"
    ? `Just a quick update: we have changed our visit to ${input.address} to ${input.when}. Sorry for any inconvenience. ${change}`
    : `We have scheduled our visit to ${input.address} for ${input.when}.\n\nPlease make sure we can reach the work area. ${change}`;
  return [`Hi ${input.greeting},`, "", visit, "", "Kind regards,", scheduleBrand(input.business)].join("\n");
}

export type NativeSchedulePlan = {
  send: boolean;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  text: string;
  scheduleKey: string;
  reason: string;
};

function emails(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const value of values) {
    const email = value.trim().toLowerCase();
    if (!email.includes("@") || seen.has(email)) continue;
    seen.add(email);
    list.push(email);
    if (list.length === 5) break;
  }
  return list;
}

/** A test phone may only be mailed at the two test addresses, with no copy. A real phone keeps the addresses it was given. */
export function nativeScheduleRecipientsAllowed(phone: string, to: string, cc: string, bcc: string): boolean {
  if (!isTestJob(phone)) return true;
  if (cc.trim() || bcc.trim()) return false;
  const allowed = new Set([scheduleTestInbox, scheduleTestCopy]);
  const tos = to.split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
  return tos.length > 0 && tos.every((part) => allowed.has(part));
}

/**
 * The schedule email Make sends from the job's Scheduled Date.
 * Tenant matches that letter. Neighbour uses the same visit text, addressed to the neighbour.
 * No email sends nothing. The schedule key is still returned so Last Schedule Emailed can be set.
 */
export function planNativeScheduleEmail(input: {
  audience: VisitFor;
  business: ScheduleCompany;
  address: string;
  tenantNames: readonly string[];
  tenantEmails: readonly string[];
  pmEmail: string;
  neighbourEmail: string;
  mentionTenant: boolean;
  start: string;
  end?: string;
  threadId?: string;
  lastScheduleEmailed?: string;
  phone?: string;
  now?: Date;
}): NativeSchedulePlan {
  const key = scheduleKey(input.start, input.end ?? "");
  const quiet = (reason: string): NativeSchedulePlan => ({ send: false, to: "", cc: "", bcc: "", subject: "", text: "", scheduleKey: key, reason });
  if (input.audience === "none") return quiet("no email");
  const address = input.address.trim() || "the property";
  const when = scheduleWhen(input.start, input.end ?? "");
  const brand = scheduleBrand(input.business);
  const update = Boolean((input.lastScheduleEmailed ?? "").trim() || (input.threadId ?? "").trim());
  const kind = update ? "update" : "booking";
  if (input.audience === "neighbour") {
    const to = input.neighbourEmail.trim().toLowerCase();
    if (!to.includes("@")) return quiet("no neighbour email");
    const mention = input.mentionTenant ? neighbourTenantLine(input.tenantNames[0] ?? "") : "";
    const letter = companyLetter({ kind, business: input.business, greeting: "there", address, when, now: input.now, start: input.start });
    return guardTest({
      send: true,
      to,
      cc: "",
      bcc: "",
      subject: update ? `Schedule Updated – ${address}` : `Repair Request At ${address} – ${brand}`,
      text: mention ? letter.replace("\n\nKind regards,", `\n\n${mention}\n\nKind regards,`) : letter,
      scheduleKey: key,
      reason: "",
    }, input.phone ?? "");
  }
  const tenants = emails(input.tenantEmails);
  const pm = input.pmEmail.trim().toLowerCase();
  const to = tenants.length > 0 ? tenants.join(", ") : (!update && pm.includes("@") ? pm : "");
  if (!to.includes("@")) return quiet("no recipient");
  const cc = !update && pm.includes("@") && !to.includes(pm) ? pm : "";
  const bcc = update ? "" : scheduleCompanyInbox(input.business);
  const greeting = tenants.length > 0 ? scheduleGreeting(input.tenantNames) : "there";
  return guardTest({
    send: true,
    to,
    cc,
    bcc,
    subject: update ? `Schedule Updated – ${address}` : `Repair Request At ${address} – ${brand}`,
    text: companyLetter({ kind, business: input.business, greeting, address, when, now: input.now, start: input.start }),
    scheduleKey: key,
    reason: "",
  }, input.phone ?? "");
}

function guardTest(plan: NativeSchedulePlan, phone: string): NativeSchedulePlan {
  if (!plan.send || !isTestJob(phone)) return plan;
  const next = { ...plan, cc: "", bcc: "" };
  const allowed = new Set([scheduleTestInbox, scheduleTestCopy]);
  const tos = next.to.split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
  if (tos.length === 0 || tos.some((part) => !allowed.has(part))) {
    return { ...next, send: false, to: "", reason: "test recipient refused" };
  }
  return { ...next, to: tos.join(", ") };
}
