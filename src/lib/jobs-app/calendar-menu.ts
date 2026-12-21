import { mapsHref } from "@/lib/jobs-app/address";
import { photosHref, type PhotoTag } from "@/lib/jobs-app/photo-tag";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { placeholderContactName, placeholderContactPhone } from "@/lib/platform/automations/flows";
import { smsComposeHref } from "@/lib/sms-link";

export const calendarHoldMs = 480;
export const calendarMovePx = 10;

export type CalendarMenuContact = {
  name: string;
  phone: string;
};

export type CalendarMenuJob = {
  jobId: string;
  business: "emoro" | "emporo";
  address: string;
  title: string;
  contacts: CalendarMenuContact[];
  smsHref: string;
};

export type CalendarMenuActionId = "maps" | "copy" | "depart" | "leave" | "before" | "after";

export type CalendarMenuAction = {
  id: CalendarMenuActionId;
  label: string;
  hint: "calendarNavigate" | "calendarCopy" | "openDepart" | "openLeave" | "calendarPhotoBefore" | "calendarPhotoAfter";
  href: string;
};

export type CalendarMenuContactAction = {
  id: string;
  label: string;
  hint: "calendarCall" | "calendarSms";
  href: string;
};

export function calendarMoved(dx: number, dy: number, limit = calendarMovePx): boolean {
  return Math.hypot(dx, dy) > limit;
}

export function calendarJobFromHref(href: string): { jobId: string; business: "emoro" | "emporo" } | null {
  const match = href.match(/\/jobs\/job\/([^?]+)\?business=(emoro|emporo)/);
  if (!match) return null;
  const jobId = decodeURIComponent(match[1] ?? "").replace(/-/g, "").trim();
  if (!jobId) return null;
  return { jobId, business: match[2] as "emoro" | "emporo" };
}

export function calendarDisplayPhone(phone: string): string {
  const normalized = normalizePhone(phone);
  if (!normalized) return phone.trim();
  const digits = normalized.startsWith("+") ? normalized.slice(1) : normalized;
  if (!digits.startsWith("61") || digits.length !== 11) return phone.trim();
  const local = `0${digits.slice(2)}`;
  if (local.startsWith("04") && local.length === 10) return `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}`;
  if (local.length === 10) return `${local.slice(0, 2)} ${local.slice(2, 6)} ${local.slice(6)}`;
  return local;
}

export function calendarCallHref(phone: string): string {
  const dial = normalizePhone(phone);
  return dial ? `tel:${dial}` : "";
}

function cleanContacts(contacts: readonly CalendarMenuContact[] | undefined): CalendarMenuContact[] {
  const seen = new Set<string>();
  const list: CalendarMenuContact[] = [];
  for (const contact of contacts ?? []) {
    const name = (contact.name ?? "").trim();
    const phone = (contact.phone ?? "").trim();
    if (name && placeholderContactName(name)) continue;
    if (phone && placeholderContactPhone(phone)) continue;
    if (!name && !phone) continue;
    const key = normalizePhone(phone) || name.toLocaleLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    list.push({ name, phone: phone && calendarCallHref(phone) ? phone : "" });
  }
  return list;
}

export function calendarMenuJob(input: {
  jobHref?: string;
  jobId?: string;
  business?: string;
  address?: string;
  title?: string;
  contacts?: readonly CalendarMenuContact[];
  smsHref?: string;
  phone?: string;
  contactName?: string;
}): CalendarMenuJob | null {
  const fromHref = input.jobHref ? calendarJobFromHref(input.jobHref) : null;
  const business = fromHref?.business ?? (input.business === "emporo" || input.business === "emoro" ? input.business : "");
  const jobId = (fromHref?.jobId || (input.jobId ?? "").replace(/-/g, "")).trim();
  if (!jobId || (business !== "emoro" && business !== "emporo")) return null;
  const address = (input.address ?? "").trim();
  const title = (input.title ?? "").trim() || address || "Job";
  const contacts = cleanContacts(input.contacts?.length ? input.contacts : input.phone || input.contactName ? [{ name: input.contactName ?? "", phone: input.phone ?? "" }] : []);
  return { jobId, business, address, title, contacts, smsHref: (input.smsHref ?? "").trim() };
}

function jobQuery(job: CalendarMenuJob): string {
  return `job=${encodeURIComponent(job.jobId)}&business=${encodeURIComponent(job.business)}`;
}

export function calendarMenuHref(action: Exclude<CalendarMenuActionId, "copy">, job: CalendarMenuJob): string {
  if (action === "maps") return job.address ? mapsHref(job.address) : "";
  if (action === "depart") return `/jobs/depart?${jobQuery(job)}`;
  if (action === "leave") return `/jobs/leave?${jobQuery(job)}`;
  const tag: PhotoTag = action === "after" ? "after" : "before";
  return photosHref(job.jobId, tag);
}

export function calendarMenuActions(job: CalendarMenuJob): CalendarMenuAction[] {
  return [
    { id: "maps", label: "Navigate (Maps)", hint: "calendarNavigate", href: calendarMenuHref("maps", job) },
    { id: "copy", label: "Copy address", hint: "calendarCopy", href: "" },
    { id: "depart", label: "Depart", hint: "openDepart", href: calendarMenuHref("depart", job) },
    { id: "leave", label: "Leave", hint: "openLeave", href: calendarMenuHref("leave", job) },
    { id: "before", label: "Take photo Before", hint: "calendarPhotoBefore", href: calendarMenuHref("before", job) },
    { id: "after", label: "Take photo After", hint: "calendarPhotoAfter", href: calendarMenuHref("after", job) },
  ];
}

function contactLabel(contact: CalendarMenuContact): string {
  const phone = contact.phone ? calendarDisplayPhone(contact.phone) : "";
  if (contact.name && phone) return `${contact.name} · ${phone}`;
  return contact.name || phone;
}

export function calendarMenuContactActions(job: CalendarMenuJob): CalendarMenuContactAction[] {
  const callable = job.contacts.filter((contact) => contact.phone && calendarCallHref(contact.phone));
  const actions: CalendarMenuContactAction[] = [];
  for (const contact of callable) {
    actions.push({
      id: `call:${normalizePhone(contact.phone) ?? contact.phone}`,
      label: `Call ${contactLabel(contact)}`,
      hint: "calendarCall",
      href: calendarCallHref(contact.phone),
    });
  }
  if (callable.length === 0) return actions;
  if (job.smsHref) {
    const only = callable.length === 1 ? callable[0] : null;
    actions.push({
      id: "sms",
      label: only ? `SMS ${contactLabel(only)}` : "SMS",
      hint: "calendarSms",
      href: job.smsHref,
    });
    return actions;
  }
  for (const contact of callable) {
    const href = smsComposeHref(contact.phone, "");
    if (!href || href === "sms:") continue;
    actions.push({
      id: `sms:${normalizePhone(contact.phone) ?? contact.phone}`,
      label: `SMS ${contactLabel(contact)}`,
      hint: "calendarSms",
      href,
    });
  }
  return actions;
}
