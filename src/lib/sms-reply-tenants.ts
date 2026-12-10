import { firstName } from "@/lib/jobs-app/contact-groups";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { placeholderContactName, placeholderContactPhone } from "@/lib/platform/automations/flows";
import type { SmsJobContact } from "@/lib/sms-reply-jobs";

/** Placeholder tenants stay out of the picker. A real tenant is unchanged. */
export function visibleSmsTenants(contacts: readonly SmsJobContact[]): SmsJobContact[] {
  const seen = new Set<string>();
  const visible: SmsJobContact[] = [];
  for (const contact of contacts) {
    const phone = normalizePhone(contact.phone);
    if (!phone || seen.has(phone)) continue;
    if (placeholderContactName(contact.name) || placeholderContactPhone(phone)) continue;
    seen.add(phone);
    visible.push({ name: contact.name, phone });
  }
  return visible;
}

/** Every visible tenant, in list order. The first booking text is one group message. */
export function firstBookingTenantPhones(contacts: readonly SmsJobContact[]): string[] {
  return visibleSmsTenants(contacts).map((contact) => contact.phone);
}

/** Today's default: the matched number, otherwise the only tenant, otherwise none. */
export function defaultSmsTenants(contacts: readonly SmsJobContact[], wantedPhone = ""): string[] {
  const visible = visibleSmsTenants(contacts);
  const wanted = normalizePhone(wantedPhone);
  if (wanted) {
    const hit = visible.find((contact) => contact.phone === wanted);
    if (hit) return [hit.phone];
  }
  if (visible.length === 1) return [visible[0]!.phone];
  return [];
}

export function orderedSmsTenants(contacts: readonly SmsJobContact[], selected: readonly string[]): SmsJobContact[] {
  const wanted = new Set(selected.map((phone) => normalizePhone(phone)).filter((phone): phone is string => Boolean(phone)));
  return visibleSmsTenants(contacts).filter((contact) => wanted.has(contact.phone));
}

/** Tapping adds a tenant. Tapping again removes them. The last one stays selected. */
export function toggleSmsTenant(contacts: readonly SmsJobContact[], selected: readonly string[], phone: string): string[] {
  const visible = visibleSmsTenants(contacts);
  const target = normalizePhone(phone);
  if (!target || !visible.some((contact) => contact.phone === target)) return orderedSmsTenants(visible, selected).map((contact) => contact.phone);
  const current = orderedSmsTenants(visible, selected).map((contact) => contact.phone);
  if (current.includes(target)) {
    if (current.length <= 1) return current;
    return current.filter((item) => item !== target);
  }
  return orderedSmsTenants(visible, [...current, target]).map((contact) => contact.phone);
}

/**
 * The word that replaces [Name] in "Hi [Name],".
 * One tenant uses a first name. Two use both first names. Three or more say all.
 */
export function smsReplyGreetingName(contacts: readonly { name: string }[]): string {
  if (contacts.length >= 3) return "all";
  const firsts = contacts.map((contact) => firstName(contact.name)).filter(Boolean);
  if (firsts.length >= 2) return `${firsts[0]} and ${firsts[1]}`;
  if (firsts.length === 1) return firsts[0]!;
  return contacts.length > 1 ? "all" : "";
}

/** Company only. "Barry Plant - Jane Gao" becomes "Barry Plant". */
export function smsAgencyName(value: string): string {
  return value.trim().split(/\s+[-–—]\s+/)[0]?.trim() ?? "";
}

/** Keep a hand-edited draft, and only change the opening Hi line. */
export function replaceSmsGreeting(text: string, greetingName: string): string {
  const name = greetingName.trim();
  if (!name || !/^Hi\s+[^,\n]+,/i.test(text)) return text;
  return text.replace(/^Hi\s+[^,\n]+,/i, `Hi ${name},`);
}

/** One group compose for two or more numbers. A single number is not handled here. */
export function smsGroupOpenHref(phones: readonly string[], body: string): string {
  const list: string[] = [];
  for (const phone of phones) {
    const normalized = normalizePhone(phone);
    if (normalized && !list.includes(normalized)) list.push(normalized);
  }
  if (list.length < 2 || !body.trim()) return "";
  return `sms://open?addresses=${list.join(",")}&body=${encodeURIComponent(body.trim())}`;
}
