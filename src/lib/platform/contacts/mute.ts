import { introEmailAddress } from "@/lib/jobs-app/intro-email";
import { normalizePhone } from "@/lib/jobs-app/phones";

export type MuteKind = "phone" | "email";

export type ContactMute = {
  kind: MuteKind;
  value: string;
};

export type MuteableContact = {
  name?: string;
  phone?: string;
  email?: string;
  phoneMuted?: boolean;
  emailMuted?: boolean;
};

/** Compact job id used as the mute and bounce key. */
export function muteJobKey(jobId: string): string {
  return jobId.replace(/-/g, "").trim().toLowerCase();
}

export function mutePhoneKey(phone: string): string {
  return normalizePhone(phone) ?? "";
}

export function muteEmailKey(email: string): string {
  const parsed = introEmailAddress(email);
  return parsed ? parsed.toLowerCase() : email.trim().toLowerCase();
}

export function muteValue(kind: MuteKind, value: string): string {
  return kind === "phone" ? mutePhoneKey(value) : muteEmailKey(value);
}

/** Case-insensitive unique emails. Blank and invalid addresses are dropped. */
export function uniqueEmails(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const value of values) {
    const email = muteEmailKey(value);
    if (!email.includes("@") || seen.has(email)) continue;
    seen.add(email);
    list.push(email);
  }
  return list;
}

export function mutedSet(mutes: readonly ContactMute[], kind: MuteKind): Set<string> {
  return new Set(mutes.filter((item) => item.kind === kind).map((item) => muteValue(kind, item.value)).filter(Boolean));
}

export function phoneIsMuted(phone: string, mutes: readonly ContactMute[]): boolean {
  const key = mutePhoneKey(phone);
  return Boolean(key) && mutedSet(mutes, "phone").has(key);
}

export function emailIsMuted(email: string, mutes: readonly ContactMute[]): boolean {
  const key = muteEmailKey(email);
  return Boolean(key) && mutedSet(mutes, "email").has(key);
}

/** Keep the original phone and email. Muted values stay visible for audit. */
export function applyMutes<T extends MuteableContact>(contacts: readonly T[], mutes: readonly ContactMute[]): Array<T & { phoneMuted: boolean; emailMuted: boolean }> {
  const phones = mutedSet(mutes, "phone");
  const emails = mutedSet(mutes, "email");
  return contacts.map((contact) => ({
    ...contact,
    phoneMuted: Boolean(contact.phone && phones.has(mutePhoneKey(contact.phone))),
    emailMuted: Boolean(contact.email && emails.has(muteEmailKey(contact.email))),
  }));
}

export function livePhones(contacts: readonly MuteableContact[]): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const contact of contacts) {
    if (contact.phoneMuted) continue;
    const phone = mutePhoneKey(contact.phone ?? "");
    if (!phone || seen.has(phone)) continue;
    seen.add(phone);
    list.push(phone);
  }
  return list;
}

export function liveEmails(contacts: readonly MuteableContact[]): string[] {
  return uniqueEmails(contacts.filter((contact) => !contact.emailMuted).map((contact) => contact.email ?? ""));
}

export function skipMutedPhones(phones: readonly string[], mutes: readonly ContactMute[]): string[] {
  const muted = mutedSet(mutes, "phone");
  const seen = new Set<string>();
  const list: string[] = [];
  for (const phone of phones) {
    const key = mutePhoneKey(phone);
    if (!key || muted.has(key) || seen.has(key)) continue;
    seen.add(key);
    list.push(key);
  }
  return list;
}

export function skipMutedEmails(emails: readonly string[], mutes: readonly ContactMute[]): string[] {
  const muted = mutedSet(mutes, "email");
  return uniqueEmails(emails).filter((email) => !muted.has(email));
}

/** Drop a muted email. A muted phone on the same tenant does not hide a good email. */
export function skipMutedEmailTenants<T extends { email?: string }>(tenants: readonly T[], mutes: readonly ContactMute[]): T[] {
  return tenants.map((tenant) => (tenant.email && emailIsMuted(tenant.email, mutes) ? { ...tenant, email: "" } : tenant));
}

export function skipMutedTenants<T extends { email?: string; phone?: string }>(tenants: readonly T[], mutes: readonly ContactMute[]): T[] {
  return skipMutedEmailTenants(tenants, mutes);
}

/** Draft only. Nothing is sent from this text. */
export function pmWrongEmailDraft(input: {
  address: string;
  tenantName: string;
  wrongEmail: string;
  bounced?: boolean;
}): { subject: string; body: string } {
  const address = input.address.trim() || "this property";
  const tenant = input.tenantName.trim() || "the tenant";
  const wrong = input.wrongEmail.trim();
  const reason = input.bounced
    ? `The intro email to ${wrong || "the tenant"} bounced.`
    : `The tenant email on file looks wrong${wrong ? ` (${wrong})` : ""}.`;
  return {
    subject: `Correct tenant email for ${address}`,
    body: [
      "Hi,",
      "",
      reason,
      `Could you please send the correct email address for ${tenant} at ${address}?`,
      "",
      "Thank you.",
    ].join("\n"),
  };
}

export function pmDraftHref(pmEmail: string, draft: { subject: string; body: string }): string {
  const to = pmEmail.trim();
  if (!to.includes("@")) return "";
  return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(draft.body)}`;
}
