import { mapsHref } from "@/lib/jobs-app/address";
import { photosHref, type PhotoTag } from "@/lib/jobs-app/photo-tag";
import { normalizePhone, phoneTelHref } from "@/lib/jobs-app/phones";
import { hiddenName, hiddenPhone } from "@/lib/platform/jobs/edit";

export const calendarHoldMs = 480;
export const calendarMovePx = 10;

export type CalendarMenuContact = {
  name: string;
  phone: string;
  role?: string;
  note?: string;
};

export type CalendarMenuJob = {
  jobId: string;
  business: "emoro" | "emporo";
  address: string;
  title: string;
  contacts: CalendarMenuContact[];
  smsHref: string;
};

export type CalendarMenuActionId = "maps" | "copy" | "sms" | "depart" | "leave" | "before" | "after";

export type CalendarMenuAction = {
  id: CalendarMenuActionId;
  label: string;
  hint: "calendarNavigate" | "calendarCopy" | "openSms" | "openDepart" | "openLeave" | "calendarPhotoBefore" | "calendarPhotoAfter";
  href: string;
};

export type CalendarMenuContactAction = {
  id: string;
  label: string;
  hint: "calendarCall" | "calendarSms";
  href: string;
  badge?: string;
  note?: string;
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
  return phoneTelHref(phone) ?? "";
}

function cleanContacts(contacts: readonly CalendarMenuContact[] | undefined): CalendarMenuContact[] {
  const seen = new Set<string>();
  const list: CalendarMenuContact[] = [];
  for (const contact of contacts ?? []) {
    const name = (contact.name ?? "").trim();
    const phone = (contact.phone ?? "").trim();
    if (name && hiddenName(name)) continue;
    if (phone && hiddenPhone(phone)) continue;
    if (!name && !phone) continue;
    const key = normalizePhone(phone) || name.toLocaleLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const next: CalendarMenuContact = { name, phone: phone && calendarCallHref(phone) ? phone : "" };
    if (contact.role) next.role = contact.role;
    if (contact.note?.trim()) next.note = contact.note.trim();
    list.push(next);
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
  if (action === "sms") return `/sms?${jobQuery(job)}`;
  if (action === "depart") return `/jobs/depart?${jobQuery(job)}`;
  if (action === "leave") return `/jobs/leave?${jobQuery(job)}`;
  const tag: PhotoTag = action === "after" ? "after" : "before";
  return photosHref(job.jobId, tag);
}

function callableContacts(job: CalendarMenuJob): CalendarMenuContact[] {
  return job.contacts.filter((contact) => contact.phone && calendarCallHref(contact.phone));
}

/** Names shown under the address when that contact has no Call row. */
export function calendarMenuHeaderContacts(job: CalendarMenuJob): CalendarMenuContact[] {
  return job.contacts.filter((contact) => contact.name && !(contact.phone && calendarCallHref(contact.phone)));
}

export function calendarMenuActions(job: CalendarMenuJob): CalendarMenuAction[] {
  const actions: CalendarMenuAction[] = [
    { id: "maps", label: "Navigate (Maps)", hint: "calendarNavigate", href: calendarMenuHref("maps", job) },
    { id: "copy", label: "Copy address", hint: "calendarCopy", href: "" },
  ];
  if (callableContacts(job).length === 0) {
    actions.push({ id: "sms", label: "SMS", hint: "openSms", href: calendarMenuHref("sms", job) });
  }
  actions.push(
    { id: "depart", label: "Depart", hint: "openDepart", href: calendarMenuHref("depart", job) },
    { id: "leave", label: "Leave", hint: "openLeave", href: calendarMenuHref("leave", job) },
    { id: "before", label: "Take photo Before", hint: "calendarPhotoBefore", href: calendarMenuHref("before", job) },
    { id: "after", label: "Take photo After", hint: "calendarPhotoAfter", href: calendarMenuHref("after", job) },
  );
  return actions;
}

function contactLabel(contact: CalendarMenuContact): string {
  const phone = contact.phone ? calendarDisplayPhone(contact.phone) : "";
  if (contact.name && phone) return `${contact.name} · ${phone}`;
  return contact.name || phone;
}

function temporaryMark(contact: CalendarMenuContact | null | undefined): { badge: string; note: string } {
  if (contact?.role !== "other") return { badge: "", note: "" };
  return { badge: "临时", note: (contact.note ?? "").trim() };
}

export function calendarMenuContactActions(job: CalendarMenuJob): CalendarMenuContactAction[] {
  const callable = callableContacts(job);
  const actions: CalendarMenuContactAction[] = [];
  for (const contact of callable) {
    const mark = temporaryMark(contact);
    actions.push({
      id: `call:${normalizePhone(contact.phone) ?? contact.phone}`,
      label: `Call ${contactLabel(contact)}`,
      hint: "calendarCall",
      href: calendarCallHref(contact.phone),
      badge: mark.badge,
      note: mark.note,
    });
  }
  if (callable.length === 0) return actions;
  const only = callable.length === 1 ? callable[0] : null;
  const mark = temporaryMark(only);
  actions.push({
    id: "sms",
    label: only ? `SMS ${contactLabel(only)}` : "SMS",
    hint: "calendarSms",
    href: calendarMenuHref("sms", job),
    badge: mark.badge,
    note: mark.note,
  });
  return actions;
}
