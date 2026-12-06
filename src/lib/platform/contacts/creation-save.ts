import { placeholderContactPhone } from "@/lib/platform/automations/flows";
import { contactFamilyName, contactOrganization, placeholderTenantEmail, placeholderTenantName, type ContactJobInput, type TenantInput } from "@/lib/platform/contacts/plan";
import { normalizePhone } from "@/lib/jobs-app/phones";
import type { DirectoryPerson } from "@/lib/platform/contacts/upsert";

export const contactLabel = {
  tenant: "ORO Tenants",
  pm: "ORO PMs",
  owner: "ORO Owners",
  trade: "ORO Trades & Suppliers",
} as const;

export const companyLabel = {
  emoro: "Emoro Building",
  emporo: "Emporo Plumbing",
} as const;

export function companyLabelFor(business: string): string {
  return business === "emporo" ? companyLabel.emporo : companyLabel.emoro;
}

const testDial = "+61430016655";

export type SavePerson = {
  role: "tenant" | "pm" | "owner";
  name: string;
  phone: string;
  email: string;
};

export const pmJobTitle = "Property Manager";

export type CreationChange = {
  action: "create" | "update";
  role: SavePerson["role"];
  resourceName: string;
  etag: string;
  givenName: string;
  familyName: string;
  organization: string;
  jobTitle: string;
  phones: string[];
  emails: string[];
  addLabel: string;
  /** Role label plus the company label. Existing contact groups are kept. */
  addLabels: string[];
  existingGroupIds: string[];
  jobId: string;
};

export type CreationSkip = { name: string; reason: string };

function phoneKey(phone: string): string {
  const trimmed = phone.trim();
  if (!trimmed || /[A-Za-z\u3400-\u9fff]/.test(trimmed) || placeholderContactPhone(trimmed)) return "";
  const dial = normalizePhone(trimmed);
  return dial ?? "";
}

function emailKey(email: string): string {
  const trimmed = email.trim();
  if (!trimmed || placeholderTenantEmail(trimmed) || !trimmed.includes("@")) return "";
  return trimmed.toLowerCase();
}

export function jobIsTest(job: Pick<ContactJobInput, "title" | "address" | "description">): boolean {
  return /\bTEST\b/.test(`${job.title}\n${job.address}\n${job.description}`);
}

/** A create must not rebuild a test contact. Starts with TEST or TEST_, or contains TEST ONLY, or uses the test mobile. */
export function testContactSkip(input: { name?: string; address?: string; organization?: string; phone?: string }): "test contact" | null {
  if (phoneKey(input.phone ?? "") === testDial) return "test contact";
  const marked = [input.name, input.address, input.organization].some((value) => {
    const text = (value ?? "").trim();
    if (!text) return false;
    return /TEST ONLY/i.test(text) || /^TEST(?:_|\b)/i.test(text);
  });
  return marked ? "test contact" : null;
}

/** Null when the person can be saved. A skip is silent and never throws. */
export function creationSkipReason(person: SavePerson, job: Pick<ContactJobInput, "title" | "address" | "description">): string | null {
  const name = person.name.trim();
  if (!name || placeholderTenantName(name)) return "placeholder";
  const dial = phoneKey(person.phone);
  const email = emailKey(person.email);
  if (dial === testDial && !jobIsTest(job)) return "test phone";
  if (!dial && !email) return "empty";
  return null;
}

function findPerson(directory: readonly DirectoryPerson[], phone: string, email: string): DirectoryPerson | undefined {
  const dial = phoneKey(phone);
  if (dial) return directory.find((person) => person.phones.some((item) => phoneKey(item) === dial));
  const mail = emailKey(email);
  if (!mail) return undefined;
  return directory.find((person) => person.emails.some((item) => emailKey(item) === mail));
}

function merged(existing: readonly string[], next: string, keyOf: (value: string) => string): string[] {
  const seen = new Map<string, string>();
  for (const value of existing) {
    const key = keyOf(value);
    if (key && !seen.has(key)) seen.set(key, keyOf === phoneKey ? key : value.trim());
  }
  const incoming = keyOf(next);
  if (incoming && !seen.has(incoming)) seen.set(incoming, keyOf === phoneKey ? incoming : next.trim());
  return [...seen.values()];
}

function peopleOf(job: ContactJobInput): SavePerson[] {
  const tenants = job.tenants.filter((tenant) => tenant.role === "tenant" || tenant.role === "owner");
  const rows: SavePerson[] = tenants.map((tenant: TenantInput) => ({
    role: tenant.role === "owner" ? "owner" : "tenant",
    name: tenant.name,
    phone: tenant.phone,
    email: tenant.email,
  }));
  if (job.pmName?.trim() || job.pmPhone?.trim() || job.pmEmail?.trim()) {
    rows.push({ role: "pm", name: job.pmName ?? "", phone: job.pmPhone ?? "", email: job.pmEmail ?? "" });
  }
  return rows;
}

/** Halfwidth and fullwidth parenthetical notes, such as (干妈客户) or （Tenant）. */
export function stripParenNotes(value: string): string {
  const normalized = value.replace(/\uFF08/g, "(").replace(/\uFF09/g, ")");
  return normalized.replace(/\(\s*(?:干妈客户|tenant)\s*\)/gi, " ").replace(/\s+/g, " ").trim();
}

/** "Barry Plant - Darren Wang" is the person Darren Wang at Barry Plant. "Optima - Faney" is Faney at Optima. */
export function pmIdentity(name: string, agency = ""): { givenName: string; familyName: string; organization: string } {
  const cleaned = collapseRepeatedName(stripParenNotes(name));
  const pieces = cleaned.split(/\s+[-–—]\s+/).map((part) => part.trim()).filter(Boolean);
  let person = cleaned;
  let organization = agency.trim();
  if (pieces.length >= 2) {
    organization = pieces[0] ?? organization;
    person = pieces.slice(1).join(" - ");
  }
  const parts = personNameParts(person);
  return { givenName: parts.givenName, familyName: parts.familyName, organization };
}

/** "Aryan Mehan Aryan Mehan" becomes "Aryan Mehan". A name that is not repeated stays as written. */
export function collapseRepeatedName(name: string): string {
  const parts = name.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (parts.length >= 2 && parts.length % 2 === 0) {
    const half = parts.length / 2;
    const left = parts.slice(0, half).join(" ");
    const right = parts.slice(half).join(" ");
    if (left.toLowerCase() === right.toLowerCase()) return left;
  }
  return parts.join(" ");
}

/** First word is the given name. The rest is the family name. */
export function personNameParts(name: string): { givenName: string; familyName: string } {
  const bits = collapseRepeatedName(stripParenNotes(name)).split(" ").filter(Boolean);
  const givenName = bits[0] ?? "";
  let familyName = bits.slice(1).join(" ");
  if (familyName.toLowerCase() === givenName.toLowerCase()) familyName = "";
  return { givenName, familyName };
}

export function samePartyName(left: string, right: string): boolean {
  const norm = (value: string) => value.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
  const a = norm(left);
  const b = norm(right);
  return Boolean(a && b && a === b);
}

function labelFor(role: SavePerson["role"]): string {
  if (role === "pm") return contactLabel.pm;
  if (role === "owner") return contactLabel.owner;
  return contactLabel.tenant;
}

/** Phone, then email. An address by itself is never a match. Placeholders are skipped. */
export function planCreationContacts(job: ContactJobInput, directory: readonly DirectoryPerson[] = []): { changes: CreationChange[]; skipped: CreationSkip[] } {
  const family = contactFamilyName(job.address);
  const organization = contactOrganization(job.description);
  const changes: CreationChange[] = [];
  const skipped: CreationSkip[] = [];
  for (const person of peopleOf(job)) {
    const existing = findPerson(directory, person.phone, person.email);
    if (!existing) {
      const testContact = testContactSkip({ name: person.name, address: job.address, organization: job.description, phone: person.phone });
      if (testContact) {
        skipped.push({ name: person.name.trim() || person.role, reason: testContact });
        continue;
      }
    }
    const reason = creationSkipReason(person, job);
    if (reason) {
      skipped.push({ name: person.name.trim() || person.role, reason });
      continue;
    }
    const pm = person.role === "pm";
    if (pm && samePartyName(person.name, job.pmAgency ?? "")) {
      skipped.push({ name: person.name.trim(), reason: "agency name" });
      continue;
    }
    const identity = pm ? pmIdentity(person.name, job.pmAgency ?? "") : null;
    const givenName = identity ? identity.givenName : collapseRepeatedName(stripParenNotes(person.name));
    const familyName = identity ? identity.familyName : family;
    const company = identity ? identity.organization : organization;
    if (!givenName || (!familyName && !pm)) {
      skipped.push({ name: givenName || person.name.trim(), reason: "no street address" });
      continue;
    }
    changes.push({
      action: existing ? "update" : "create",
      role: person.role,
      resourceName: existing?.resourceName ?? "",
      etag: existing?.etag ?? "",
      givenName,
      familyName,
      organization: company,
      jobTitle: pm ? pmJobTitle : "",
      phones: merged(existing?.phones ?? [], person.phone, phoneKey),
      emails: merged(existing?.emails ?? [], person.email, emailKey),
      addLabel: labelFor(person.role),
      addLabels: [labelFor(person.role), companyLabelFor(job.business)],
      existingGroupIds: existing?.memberships ?? [],
      jobId: job.id,
    });
  }
  return { changes, skipped };
}

export function creationWriteRequest(change: CreationChange, groups: Record<string, string> = {}): { method: "POST" | "PATCH"; url: string; body: Record<string, unknown> } {
  const names = [{ givenName: change.givenName, familyName: change.familyName }];
  const organizations = [{ name: change.organization, ...(change.jobTitle ? { title: change.jobTitle } : {}) }];
  const phoneNumbers = change.phones.filter((value) => phoneKey(value)).map((value) => ({ value: phoneKey(value) }));
  const emailAddresses = change.emails.map((value) => ({ value }));
  const wanted = change.addLabels.length > 0 ? change.addLabels : [change.addLabel];
  const ids = [...change.existingGroupIds];
  for (const name of wanted) {
    const id = groups[name] ?? "";
    if (id && !ids.includes(id)) ids.push(id);
  }
  const memberships = ids.map((id) => ({ contactGroupMembership: { contactGroupResourceName: id } }));
  const body: Record<string, unknown> = { names, organizations };
  if (phoneNumbers.length > 0) body.phoneNumbers = phoneNumbers;
  if (emailAddresses.length > 0) body.emailAddresses = emailAddresses;
  if (memberships.length > 0) body.memberships = memberships;
  if (change.action === "create") return { method: "POST", url: "https://people.googleapis.com/v1/people:createContact", body };
  const resource = change.resourceName.replace(/^\/+/, "");
  const fields = ["names", "organizations", phoneNumbers.length ? "phoneNumbers" : "", emailAddresses.length ? "emailAddresses" : "", memberships.length ? "memberships" : ""].filter(Boolean).join(",");
  return {
    method: "PATCH",
    url: `https://people.googleapis.com/v1/${resource}:updateContact?updatePersonFields=${fields}`,
    body: { ...body, etag: change.etag, resourceName: resource },
  };
}
