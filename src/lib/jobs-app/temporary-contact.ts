import { normalisePropertyAddress } from "@/lib/jobs-app/job-place";
import { placeholderKind } from "@/lib/platform/fields";
import { usableContactPhone } from "@/lib/jobs-app/contact-review";

export const temporaryContactLabel = "Temporary contact";
export const temporaryContactBadge = "临时";

export type TemporarySuggestion = {
  name: string;
  phone: string;
  email: string;
  note: string;
};

export type TemporaryHistoryRow = {
  jobId: string;
  propertyId: string;
  address: string;
  name: string;
  phone: string;
  email: string;
  note: string;
};

export function clipContactNote(value: string): string {
  return value.replace(/[\u0000-\u001F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
}

export function isTemporaryRole(role: string | undefined): boolean {
  return (role ?? "").trim().toLowerCase() === "other";
}

/** A temporary contact is job-scoped. Only a real tenant is copied onto platform.job_tenants. */
export function contactCopiesToJobTenants(role: string): boolean {
  return role === "tenant";
}

function sameId(left: string, right: string): boolean {
  return left.replace(/-/g, "").toLowerCase() === right.replace(/-/g, "").toLowerCase();
}

function phoneKey(phone: string): string {
  return phone.replace(/\D/g, "");
}

function sameProperty(left: string, right: string): boolean {
  const a = left.trim();
  const b = right.trim();
  return Boolean(a) && Boolean(b) && sameId(a, b);
}

function sameAddress(left: string, right: string): boolean {
  const a = normalisePropertyAddress(left).toLowerCase();
  const b = normalisePropertyAddress(right).toLowerCase();
  return Boolean(a) && a === b;
}

/**
 * Earlier temporary contacts at this property or normalised address.
 * The current job is excluded. Nothing here is attached until the user taps one.
 */
export function sameAddressTemporarySuggestions(input: {
  currentJobId: string;
  propertyId: string;
  address: string;
  rows: readonly TemporaryHistoryRow[];
  alreadyPhones?: readonly string[];
}): TemporarySuggestion[] {
  const taken = new Set((input.alreadyPhones ?? []).map(phoneKey).filter(Boolean));
  const seen = new Set<string>();
  const suggestions: TemporarySuggestion[] = [];
  for (const row of input.rows) {
    if (sameId(row.jobId, input.currentJobId)) continue;
    const samePlace = sameProperty(row.propertyId, input.propertyId) || sameAddress(row.address, input.address);
    if (!samePlace) continue;
    const name = row.name.trim();
    const phone = row.phone.trim();
    const email = row.email.trim();
    const note = clipContactNote(row.note);
    if (!name && !phone && !email) continue;
    const key = phoneKey(phone) || name.toLowerCase();
    if (!key || seen.has(key) || (phoneKey(phone) && taken.has(phoneKey(phone)))) continue;
    seen.add(key);
    suggestions.push({ name, phone, email, note });
    if (suggestions.length >= 8) break;
  }
  return suggestions;
}

type ScheduleContact = {
  role?: string;
  name?: string;
  phone?: string;
  email?: string;
  phoneMuted?: boolean;
  emailMuted?: boolean;
};

/**
 * Who a schedule or booking email may address on its own.
 * Tenants first, then the owner. A temporary contact is never the fallback.
 */
export function namedScheduleContact<T extends ScheduleContact>(contacts: readonly T[]): T | undefined {
  const tenants = contacts.filter((contact) => (contact.role ?? "") === "tenant");
  const bookable = tenants.filter((contact) => placeholderKind(contact.name ?? "", contact.email ?? "") === null && (contact.phone ?? "").trim() && !contact.phoneMuted);
  return bookable[0]
    ?? tenants.find((contact) => !contact.phoneMuted && !contact.emailMuted)
    ?? tenants[0]
    ?? contacts.find((contact) => contact.role === "owner");
}

/** Tenant, then owner. Neighbour and temporary stay out of automatic email. */
export function automaticEmailContact<T extends { role?: string }>(contacts: readonly T[], prefer: "tenant" | "owner"): T | undefined {
  const role = (contact: T) => (contact.role ?? "").trim().toLowerCase();
  if (prefer === "owner") {
    return contacts.find((contact) => role(contact) === "owner") ?? contacts.find((contact) => role(contact) === "tenant" || role(contact) === "");
  }
  return contacts.find((contact) => role(contact) === "tenant" || role(contact) === "");
}

export type SmsTemporaryPerson = { name: string; phone: string; note?: string };
export type SmsTenantPerson = { name: string; phone: string };

/** Temporary contacts stay in their own list, ranked ahead of tenants for the chooser. */
export function splitSmsContacts(contacts: readonly { name?: string; phone?: string; role?: string; note?: string }[]): {
  tenants: SmsTenantPerson[];
  temporaryContacts: SmsTemporaryPerson[];
} {
  const tenants: SmsTenantPerson[] = [];
  const temporaryContacts: SmsTemporaryPerson[] = [];
  for (const contact of contacts) {
    const phone = (contact.phone ?? "").trim();
    const name = (contact.name ?? "").trim();
    if (isTemporaryRole(contact.role)) {
      if (!phone || temporaryContacts.some((person) => person.phone === phone)) continue;
      const note = clipContactNote(contact.note ?? "");
      temporaryContacts.push(note ? { name, phone, note } : { name, phone });
      continue;
    }
    const role = (contact.role ?? "").trim().toLowerCase();
    if (role && role !== "tenant") continue;
    if (!phone || tenants.some((person) => person.phone === phone)) continue;
    tenants.push({ name, phone });
  }
  return { tenants, temporaryContacts };
}

/** The number Messages should open. A picked temporary contact is one recipient, never mixed into the tenant list. */
export function smsSendPhones(input: {
  audience: string;
  pick: string;
  temporary: readonly SmsTemporaryPerson[];
  tenants: readonly SmsTenantPerson[];
  pmPhone: string;
}): { phones: string[]; temporary: boolean; name: string; note: string } {
  if (input.audience === "pm") {
    const phone = input.pmPhone.trim();
    return { phones: usableContactPhone({phone}) ? [phone] : [], temporary: false, name: "", note: "" };
  }
  if (input.pick.startsWith("temp:")) {
    const selected = input.temporary.find((person) => input.pick === `temp:${person.phone}` && usableContactPhone(person));
    // A removed or invalid selection must not silently switch to another recipient.
    return selected ? { phones: [selected.phone], temporary: true, name: selected.name, note: selected.note ?? "" }
      : { phones: [], temporary: true, name: "", note: "" };
  }
  const tenants = input.tenants.filter(usableContactPhone);
  return { phones: tenants.map((person) => person.phone), temporary: false, name: tenants[0]?.name ?? "", note: "" };
}
