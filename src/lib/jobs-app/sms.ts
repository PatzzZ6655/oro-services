import { firstName } from "@/lib/jobs-app/contact-groups";
import { formatTenantSms } from "@/lib/jobs-app/sms-layout";
import { introBookedWhen } from "@/lib/jobs-app/intro-email";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { placeholderContactName, placeholderContactPhone } from "@/lib/platform/automations/flows";

/**
 * iOS Messages links.
 *
 * One ticked recipient uses a normal single-number link. iOS wants an
 * ampersand before the body, not `?body=`:
 *   sms:+61412345678&body=<urlencoded>
 *
 * Two or more open one group compose, so replies for that house stay in one
 * thread. The form this app uses (the one requested for iOS) is:
 *   sms:/open?addresses=+61411,+61422&body=<urlencoded>
 * Addresses keep a literal "+" and commas. Only the body is percent-encoded.
 *
 * If that sheet does not open, the screen also offers the older comma form:
 *   sms:+61411,+61422&body=<urlencoded>
 *
 * The shared body keeps the Make wording after the greeting. A leading
 * single-person greeting is replaced:
 * - 1 name: "Hi Caroline," from "Caroline Bennetts"
 * - 2 names: "Hi Caroline and Sam,"
 * - 3 or more distinct names: "Hi all,"
 * - several people with no name: "Hi all,"
 * - one person and no name: "Hi,"
 */
/** A placeholder tenant is not greeted and is not counted. */
export function smsPeople(people: readonly { name: string; phone?: string }[]): { name: string; phone: string }[] {
  const seen = new Set<string>();
  const visible: { name: string; phone: string }[] = [];
  for (const person of people) {
    const phone = person.phone ? normalizePhone(person.phone) ?? "" : "";
    if (placeholderContactName(person.name)) continue;
    if (phone && placeholderContactPhone(phone)) continue;
    const key = phone || person.name.trim().toLocaleLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    visible.push({ name: person.name, phone });
  }
  return visible;
}

export function groupGreeting(names: string[], recipientCount: number): string {
  const clean: string[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const trimmed = name.trim();
    if (!trimmed || placeholderContactName(trimmed)) continue;
    const key = trimmed.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const spoken = firstName(trimmed);
    if (spoken) clean.push(spoken);
  }
  if (clean.length === 0) return recipientCount > 1 ? "Hi all," : "Hi,";
  if (clean.length === 1) return `Hi ${clean[0]},`;
  if (clean.length === 2) return `Hi ${clean[0]} and ${clean[1]},`;
  return "Hi all,";
}

/** A Notion Scheduled Date means the tenant text should confirm the booking. */
export function defaultTenantSmsMode(scheduled: string): "contact" | "booked" {
  return scheduled.trim() ? "booked" : "contact";
}

/** Same greeting as the group SMS. The slot uses the intro email's date wording. */
export function bookedTenantSms(input: {
  names: string[];
  recipientCount: number;
  brand: string;
  address: string;
  scheduled: string;
}): string {
  const greeting = groupGreeting(input.names, input.recipientCount);
  const slot = introBookedWhen(input.scheduled);
  return formatTenantSms(`${greeting} Pat from ${input.brand} here. Just confirming we're booked in for ${slot} for the repair at ${input.address}. Please make sure we can access the work area at that time. If you need to change it, just let me know as early as you can. Thanks!`);
}

function escapeName(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function stripGreeting(source: string, names: string[] = []): string {
  const trimmed = source.trim();
  const comma = /^(?:hi|hello|hey|dear)\s+([^,\n!]{1,80}),\s*([\s\S]*)$/i.exec(trimmed);
  if (comma?.[1] && comma[1].trim().length <= 60) return (comma[2] ?? "").trim();

  const named = names.map((name) => name.trim()).filter(Boolean);
  if (named.length > 0) {
    const pattern = named.map((name) => escapeName(name)).join("|");
    const specific = new RegExp(`^(?:hi|hello|hey|dear)\\s+(?:${pattern})\\b\\s*[,!]?\\s*`, "i").exec(trimmed);
    if (specific) return trimmed.slice(specific[0].length).trim();
  }

  const excited = /^(?:hi|hello|hey|dear)\s+([^!\n]{1,40})!\s*([\s\S]*)$/i.exec(trimmed);
  if (excited?.[1] && !excited[1].includes(",")) return (excited[2] ?? "").trim();

  const chinese = /^(?:你好|您好)[，,]?\s*([^，,\n]{0,40}?)[，,]\s*([\s\S]*)$/.exec(trimmed);
  if (chinese) return (chinese[2] ?? "").trim();
  return trimmed;
}

export function messageBody(source: string, names: string[], recipientCount: number): string {
  const people = names.filter((name) => name.trim() && !placeholderContactName(name));
  const rest = stripGreeting(source, people);
  const greeting = groupGreeting(people, people.length > 0 ? people.length : recipientCount);
  if (!rest) return greeting;
  return formatTenantSms(`${greeting} ${rest}`);
}

export type SmsContact = { name: string; phone: string; sms: string };

function selectedContacts(contacts: SmsContact[], tickedPhones: string[]): SmsContact[] {
  const ticked = new Set(tickedPhones.map((phone) => normalizePhone(phone)).filter((phone): phone is string => Boolean(phone)));
  return contacts.filter((contact) => {
    const phone = normalizePhone(contact.phone);
    return Boolean(phone && ticked.has(phone));
  });
}

function smsSource(topSms: string, contacts: SmsContact[], selected: SmsContact[]): string {
  return (
    selected.find((contact) => contact.sms.trim())?.sms ??
    contacts.find((contact) => contact.sms.trim())?.sms ??
    topSms
  ).trim();
}

export function sharedSms(topSms: string, contacts: SmsContact[], tickedPhones: string[]): string {
  const selected = selectedContacts(contacts, tickedPhones);
  const source = smsSource(topSms, contacts, selected);
  if (!source) return "";
  return messageBody(source, selected.map((contact) => contact.name), selected.length);
}

export function thankYouVoucherSentence(code: string, validUntil: string): string {
  return `As a thank-you, here's a $60 voucher just for you: ${code} (min. spend $150, valid until ${validUntil}, T&Cs apply). Mention it when you book your own job with us and we'll take $60 off.`;
}

/** Job complete: keep Make's message, and use the current thank-you voucher sentence. */
export function completeJobSms(text: string): string {
  return text.replace(
    /As a thank-you, here is a \$60 voucher: ([A-Z]{3}-[A-Z0-9]+), valid until ([^.]+)\. Mention it when you book with us again and we'll take \$60 off\./g,
    (_match, code: string, validUntil: string) => thankYouVoucherSentence(code, validUntil.trim()),
  );
}

export function tenantSms(topSms: string, contacts: SmsContact[], tickedPhones: string[]): string {
  return completeJobSms(smsSource(topSms, contacts, selectedContacts(contacts, tickedPhones)));
}

export function smsHref(phones: string[], body: string): { href: string; fallback: string | null } | null {
  const list: string[] = [];
  for (const phone of phones) {
    const normalized = normalizePhone(phone);
    if (normalized && !list.includes(normalized)) list.push(normalized);
  }
  if (list.length === 0 || !body.trim()) return null;
  const encoded = encodeURIComponent(body);
  if (list.length === 1) return { href: `sms:${list[0]}&body=${encoded}`, fallback: null };
  const joined = list.join(",");
  return {
    href: `sms:/open?addresses=${joined}&body=${encoded}`,
    fallback: `sms:${joined}&body=${encoded}`,
  };
}
