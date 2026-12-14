import { formatTenantSms } from "@/lib/jobs-app/sms-layout";
import type { Business } from "@/lib/jobs-app/types";
import { nativePathOpen, realSwitchOn } from "@/lib/platform/real-switch";
import { isTestJob } from "@/lib/platform/test-job";

/** Off unless the env is exactly 1. Every other job still calls Make. */
export function nativeDepartEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_DEPART?: string }).PLATFORM_NATIVE_DEPART === "1";
}

/** Native Depart only when the flag is on and a contact phone is 0430016655. */
export function nativeDepartAllowed(phones: readonly string[], env: object = process.env): boolean {
  return nativePathOpen({ enabled: nativeDepartEnabled(env), testJob: phones.some((phone) => isTestJob(phone)), real: realSwitchOn(env, "depart") });
}

/** A second press, or Make and the platform together, inside this window does not create another visit. */
export const departRepeatMs = 2 * 60 * 1000;

export type DepartPerson = { name: string; phone: string; role: string; createdAt: string };

export type DepartVisit = { id: string; number: number; departedAt: string; photos: string; leftAt?: string };

export function departBrand(business: Business): string {
  return business === "emporo" ? "Emporo Plumbing" : "Emoro Building";
}

/** Make keeps a phone only when it is a real 9-digit Australian mobile. 0400000000 is dropped. */
export function departPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  let national = digits;
  if (national.startsWith("61")) national = national.slice(2);
  else if (national.startsWith("0")) national = national.slice(1);
  if (national.length !== 9 || national === "400000000") return "";
  return `+61${national}`;
}

export function departFirstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? "";
}

/** The existing Notion Status option. Not created or renamed here. */
export const quotingStatusName = "Quoting";

export type DepartKind = "repair" | "quote";

export function departKind(value: unknown): DepartKind | "" {
  return value === "repair" || value === "quote" ? value : "";
}

function departKeepsStatus(status: string): boolean {
  return status.startsWith("In Progress") || status.startsWith("Aftercare") || status.startsWith("Invoicing") || status === "Complete" || status === "Mark as Job Finish";
}

/** A quoting job asks on every visit. Any other first visit asks too. In Progress, Aftercare, invoicing, and Complete do not. */
export function departAsksKind(visit: number, status: string): boolean {
  if (departKeepsStatus(status)) return false;
  if (status.startsWith("Quoting")) return true;
  return visit === 1;
}

export function departQuoteSentence(visit: number, status: string, kind: DepartKind | ""): boolean {
  if (kind === "quote") return true;
  if (kind === "repair") return false;
  return visit === 1 && status.startsWith("Quoting");
}

/**
 * Make's stored Depart sentence. The wording is not edited.
 * First visit for a quote: inspect and quote.
 * First visit for a repair: up next.
 * A later visit: back to continue the work.
 */
export function departSms(input: { name: string; brand: string; address: string; visit: number; status: string; kind?: DepartKind | "" }): string {
  const first = departFirstName(input.name);
  const hello = first ? `Hi ${first}` : "Hi";
  const middle = departQuoteSentence(input.visit, input.status, input.kind ?? "")
    ? `We're heading to ${input.address} next to inspect and quote the job, and we'll be with you shortly.`
    : input.visit === 1
      ? `Your repair job at ${input.address} is up next on our schedule today, and we'll visit you shortly.`
      : `Your job at ${input.address} is up next on our schedule today, and we'll be back shortly to continue the work.`;
  return formatTenantSms(`${hello}, this is ${input.brand}. ${middle} Thank you. - ${input.brand}`);
}

/** A skipped departure uses the same first-visit status move as Depart. A quoting job is left as it is. */
export function statusAfterSkippedDepart(current: string): string {
  const name = current.trim();
  const kind: DepartKind | "" = name.startsWith("Quoting") ? "" : "repair";
  return departNextStatus(1, name, kind) ?? name;
}

export function departNextStatus(visit: number, status: string, kind: DepartKind | "" = ""): "In Progress" | typeof quotingStatusName | null {
  if (departKeepsStatus(status)) return null;
  if (status.startsWith("Quoting")) return kind === "repair" ? "In Progress" : null;
  if (visit !== 1) return null;
  if (kind === "quote") return quotingStatusName;
  if (kind === "repair") return "In Progress";
  return null;
}

export function departContacts(people: readonly DepartPerson[]): DepartPerson[] {
  const ordered = [...people].sort((left, right) => (left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0));
  const tenants = ordered.filter((person) => person.role === "Tenant" || person.role.trim() === "");
  if (tenants.length > 0) return tenants;
  return ordered.filter((person) => person.role === "Owner");
}

/** Shown when Depart is pressed again before Leave. The time is Melbourne. */
export function alreadyDepartedMessage(departedAt: string): string {
  const date = new Date(departedAt);
  if (!departedAt.trim() || Number.isNaN(date.getTime())) return "Already departed. Nothing else was recorded.";
  const clock = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date).replace(/\s+/g, " ").toLowerCase();
  return `Already departed at ${clock}. Nothing else was recorded.`;
}

export function departRepeat(departedAt: string, now: Date, leftAt = ""): boolean {
  if (leftAt.trim()) return false;
  const then = Date.parse(departedAt);
  if (!Number.isFinite(then)) return false;
  const age = now.getTime() - then;
  return age >= 0 && age < departRepeatMs;
}

export function melbourneDepartStamp(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Melbourne",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset",
  }).formatToParts(now);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const offset = pick("timeZoneName").replace("GMT", "") || "+00:00";
  return `${pick("year")}-${pick("month")}-${pick("day")}T${pick("hour")}:${pick("minute")}:${pick("second")}${offset}`;
}
