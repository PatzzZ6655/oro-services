import { addressesMatch, canonicalAddress } from "@/lib/platform/contacts/address";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { contactFamilyName, contactOrganization, placeholderTenantEmail, placeholderTenantName, type ContactJobInput, type TenantInput } from "@/lib/platform/contacts/plan";
import { placeholderContactPhone } from "@/lib/platform/automations/flows";

export type DirectoryPerson = {
  resourceName: string;
  etag: string;
  givenName: string;
  familyName: string;
  organization: string;
  phones: string[];
  emails: string[];
  note: string;
  /** Existing contact-group resource names. Missing means none were read. */
  memberships?: string[];
};

export type UpsertChange = {
  kind: "create" | "update-company" | "update-format" | "return" | "moved-out";
  resourceName: string;
  etag: string;
  givenName: string;
  familyName: string;
  organization: string;
  phone: string;
  email: string;
  note: string;
  jobId: string;
};

const movedOut = / \(moved out \d{4}-\d{2}\)$/;

const liveWords = new Set(["1", "true", "yes", "on"]);

/** CONTACTS_AUTOSAVE_LIVE is the only switch. "1", "true", "yes", and "on" count, after trimming. */
export function contactsAutosaveLive(env: { CONTACTS_AUTOSAVE_LIVE?: string } = { CONTACTS_AUTOSAVE_LIVE: process.env["CONTACTS_AUTOSAVE_LIVE"] }): boolean {
  const value = typeof env.CONTACTS_AUTOSAVE_LIVE === "string" ? env.CONTACTS_AUTOSAVE_LIVE.trim().toLowerCase() : "";
  return liveWords.has(value);
}

function addressFromTitle(title: string): string {
  return title.split("_").map((part) => part.trim()).find((part) => /\d/.test(part) && part.includes(",")) ?? "";
}

function jobPlace(job: Pick<ContactJobInput, "address" | "title">): string {
  return contactFamilyName(job.address) || contactFamilyName(addressFromTitle(job.title));
}

export function isDarwinBoronia(job: Pick<ContactJobInput, "address" | "title">): boolean {
  const sample = "34 Darwin Rd, Boronia";
  if (addressesMatch(job.address, sample) || addressesMatch(addressFromTitle(job.title), sample)) return true;
  const glued = canonicalAddress(job.address) || canonicalAddress(addressFromTitle(job.title));
  return glued === "34 darwin road boronia";
}

export function melbourneDay(now = new Date()): { month: string; date: string } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value ?? "";
  const month = parts.find((part) => part.type === "month")?.value ?? "";
  const day = parts.find((part) => part.type === "day")?.value ?? "";
  return { month: `${year}-${month}`, date: `${year}-${month}-${day}` };
}

export function givenNameBase(name: string): string {
  return name.replace(movedOut, "").trim();
}

export function movedOutName(name: string, month: string): string {
  const base = givenNameBase(name);
  return base ? `${base} (moved out ${month})` : name.trim();
}

function phoneKey(phone: string): string {
  const trimmed = phone.trim();
  if (!trimmed || placeholderContactPhone(trimmed)) return "";
  return normalizePhone(trimmed) ?? "";
}

function emailKey(email: string): string {
  const trimmed = email.trim();
  if (!trimmed || placeholderTenantEmail(trimmed) || !trimmed.includes("@")) return "";
  return trimmed.toLowerCase();
}

function personPhoneKeys(person: DirectoryPerson): string[] {
  return person.phones.map((phone) => phoneKey(phone)).filter(Boolean);
}

function personEmailKeys(person: DirectoryPerson): string[] {
  return person.emails.map((email) => emailKey(email)).filter(Boolean);
}

/** Phone first, then email. An address match is never a person match. */
export function matchTenant(person: DirectoryPerson, phone: string, email: string): boolean {
  const phoneMatch = phoneKey(phone);
  if (phoneMatch) return personPhoneKeys(person).includes(phoneMatch);
  const emailMatch = emailKey(email);
  return Boolean(emailMatch) && personEmailKeys(person).includes(emailMatch);
}

function sameAddress(left: string, right: string): boolean {
  return addressesMatch(left, right);
}

function appendNote(existing: string, line: string): string {
  const current = existing.trim();
  if (!line || current.includes(line)) return current;
  return current ? `${current}\n${line}` : line;
}

/**
 * The Boronia job still has only the Unknown* placeholder in Notion.
 * These are the tenants from the property manager's email, used when that
 * address has no real tenant on the job.
 */
export const boroniaBackfill: TenantInput[] = [
  { notionId: "backfill-frances", name: "Frances Quittner", phone: "0418556297", email: "franquittner@gmail.com", role: "tenant", googleContactId: "" },
  { notionId: "backfill-kieran", name: "Kieran Quittner", phone: "", email: "kieranqui@icloud.com", role: "tenant", googleContactId: "" },
  { notionId: "backfill-lauren", name: "Lauren Quittner", phone: "", email: "laurenquittner@hotmail.com", role: "tenant", googleContactId: "" },
];

export function tenantsToSave(job: ContactJobInput): TenantInput[] {
  const listed = job.tenants.filter((tenant) => tenant.role === "tenant");
  const real = listed.filter((tenant) => !placeholderTenantName(tenant.name) && (phoneKey(tenant.phone) || emailKey(tenant.email)));
  if (real.length > 0) return real;
  if (isDarwinBoronia(job)) return boroniaBackfill;
  return [];
}

/** The preview and Save now both start from this job, including the PM-email fallback. */
export function jobForPlan(job: ContactJobInput): ContactJobInput {
  const saving = tenantsToSave(job);
  const savingIds = new Set(saving.map((tenant) => tenant.notionId));
  const already = saving.every((tenant) => job.tenants.some((item) => item.notionId === tenant.notionId));
  if (already && saving.length > 0) return job;
  const placeholders = job.tenants.filter((tenant) => !savingIds.has(tenant.notionId));
  return { ...job, tenants: [...placeholders, ...saving] };
}

function inNewFormat(person: DirectoryPerson, tenantName: string, familyName: string): boolean {
  return givenNameBase(person.givenName).toLowerCase() === tenantName.trim().toLowerCase() && addressesMatch(person.familyName, familyName);
}

/**
 * Current tenants are created or, when the same phone or email already exists, updated.
 * A repeat of the same tenant changes the company only.
 * A moved-out tenant who comes back loses the tag.
 * Anyone else already filed under this address is marked moved out. Nobody is deleted.
 */
export function planContactUpsert(job: ContactJobInput, directory: readonly DirectoryPerson[], now = new Date()): UpsertChange[] {
  const familyName = jobPlace(job);
  const organization = contactOrganization(job.description);
  if (!familyName) return [];
  const when = melbourneDay(now);
  const tenants = tenantsToSave(job);
  const changes: UpsertChange[] = [];
  const kept = new Set<string>();

  for (const tenant of tenants) {
    const phone = phoneKey(tenant.phone) ? tenant.phone.trim() : "";
    const email = emailKey(tenant.email);
    const existing = directory.find((person) => matchTenant(person, phone, email));
    if (!existing) {
      changes.push({
        kind: "create",
        resourceName: "",
        etag: "",
        givenName: tenant.name.trim(),
        familyName,
        organization,
        phone,
        email,
        note: "",
        jobId: job.id,
      });
      continue;
    }
    kept.add(existing.resourceName);
    if (!movedOut.test(existing.givenName) && !inNewFormat(existing, tenant.name, familyName)) {
      changes.push({
        kind: "update-format",
        resourceName: existing.resourceName,
        etag: existing.etag,
        givenName: tenant.name.trim(),
        familyName,
        organization,
        phone: "",
        email: "",
        note: existing.note,
        jobId: job.id,
      });
      continue;
    }
    if (movedOut.test(existing.givenName)) {
      changes.push({
        kind: "return",
        resourceName: existing.resourceName,
        etag: existing.etag,
        givenName: givenNameBase(tenant.name),
        familyName,
        organization,
        phone,
        email,
        note: appendNote(existing.note, `Returned ${when.date}.`),
        jobId: job.id,
      });
      continue;
    }
    if (existing.organization !== organization) {
      changes.push({
        kind: "update-company",
        resourceName: existing.resourceName,
        etag: existing.etag,
        givenName: existing.givenName,
        familyName: existing.familyName,
        organization,
        phone: "",
        email: "",
        note: existing.note,
        jobId: job.id,
      });
    }
  }

  for (const person of directory) {
    if (!sameAddress(person.familyName, familyName) || kept.has(person.resourceName)) continue;
    if (movedOut.test(person.givenName)) continue;
    if (tenants.some((tenant) => matchTenant(person, tenant.phone, tenant.email))) continue;
    changes.push({
      kind: "moved-out",
      resourceName: person.resourceName,
      etag: person.etag,
      givenName: movedOutName(person.givenName, when.month),
      familyName: person.familyName,
      organization: person.organization,
      phone: "",
      email: "",
      note: appendNote(person.note, `Moved out ${when.date}.`),
      jobId: job.id,
    });
  }
  return changes;
}

export function contactWriteRequest(change: UpsertChange): { method: "POST" | "PATCH"; url: string; body: Record<string, unknown> } {
  const names = [{ givenName: change.givenName, familyName: change.familyName }];
  const organizations = [{ name: change.organization }];
  if (change.kind === "create") {
    const body: Record<string, unknown> = { names, organizations };
    if (change.phone) body.phoneNumbers = [{ value: change.phone }];
    if (change.email) body.emailAddresses = [{ value: change.email }];
    return { method: "POST", url: "https://people.googleapis.com/v1/people:createContact", body };
  }
  const resource = change.resourceName.replace(/^\/+/, "");
  const fields = change.kind === "update-company"
    ? "organizations"
    : change.kind === "update-format"
      ? "names,organizations"
      : change.kind === "moved-out"
        ? "names,biographies"
        : "names,organizations,biographies";
  const body: Record<string, unknown> = { etag: change.etag, resourceName: resource };
  if (change.kind === "update-company") body.organizations = organizations;
  else if (change.kind === "update-format") {
    body.names = names;
    body.organizations = organizations;
  } else {
    body.names = names;
    body.biographies = [{ value: change.note, contentType: "TEXT_PLAIN" }];
    if (change.kind === "return") body.organizations = organizations;
  }
  return { method: "PATCH", url: `https://people.googleapis.com/v1/${resource}:updateContact?updatePersonFields=${fields}`, body };
}

export type SaveReport = {
  live: boolean;
  created: number;
  updated: number;
  movedOut: number;
  returned: number;
  failed: number;
  reason: string;
};

/** A skip or a failed write is not a 200. */
export function saveHttpResult(report: SaveReport): { status: number; body: SaveReport & { ok: boolean; error: string } } {
  const summary = `${report.created} created, ${report.updated} updated, ${report.movedOut} moved out, ${report.returned} returned, ${report.failed} failed. ${report.reason}`;
  const body = { ...report, ok: false, error: summary, reason: summary };
  if (!report.live) return { status: 409, body };
  if (report.failed > 0) return { status: 502, body };
  const wrote = report.created + report.updated + report.movedOut + report.returned;
  if (wrote === 0) return { status: 422, body };
  return { status: 200, body: { ...body, ok: true } };
}
