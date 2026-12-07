import type { Business } from "@/lib/jobs-app/types";
import { isTestJob } from "@/lib/platform/test-job";

/** Off unless the env is exactly 1. Every other job still calls Make. */
export function nativeDepartEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_DEPART?: string }).PLATFORM_NATIVE_DEPART === "1";
}

/** Native Depart only when the flag is on and a contact phone is 0430016655. */
export function nativeDepartAllowed(phones: readonly string[], env: object = process.env): boolean {
  return nativeDepartEnabled(env) && phones.some((phone) => isTestJob(phone));
}

/** A second press, or Make and the platform together, inside this window does not create another visit. */
export const departRepeatMs = 2 * 60 * 1000;

export type DepartPerson = { name: string; phone: string; role: string; createdAt: string };

export type DepartVisit = { id: string; number: number; departedAt: string; photos: string };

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

/**
 * Make's stored Depart sentence. The wording is not edited.
 * First visit, status starting with Quoting: inspect and quote.
 * First visit otherwise: repair, up next.
 * A later visit: back to continue the work.
 */
export function departSms(input: { name: string; brand: string; address: string; visit: number; status: string }): string {
  const first = departFirstName(input.name);
  const hello = first ? `Hi ${first}` : "Hi";
  const quoting = input.status.slice(0, 7) === "Quoting";
  const middle = input.visit === 1
    ? quoting
      ? `We're heading to ${input.address} next to inspect and quote the job, and we'll be with you shortly.`
      : `Your repair job at ${input.address} is up next on our schedule today, and we'll visit you shortly.`
    : `Your job at ${input.address} is up next on our schedule today, and we'll be back shortly to continue the work.`;
  return `${hello}, this is ${input.brand}. ${middle} Thank you. - ${input.brand}`;
}

/** First visit only. Quoting, Aftercare, and anything already In Progress stay as they are. */
export function departNextStatus(visit: number, status: string): "In Progress" | null {
  if (visit !== 1) return null;
  if (status.includes("In Progress")) return null;
  if (status.slice(0, 7) === "Quoting") return null;
  if (status.slice(0, 9) === "Aftercare") return null;
  return "In Progress";
}

export function departContacts(people: readonly DepartPerson[]): DepartPerson[] {
  const ordered = [...people].sort((left, right) => (left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0));
  const tenants = ordered.filter((person) => person.role === "Tenant" || person.role.trim() === "");
  if (tenants.length > 0) return tenants;
  return ordered.filter((person) => person.role === "Owner");
}

export function departRepeat(departedAt: string, now: Date): boolean {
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
