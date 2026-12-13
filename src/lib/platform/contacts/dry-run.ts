import { contactRole, roleLabel, type ContactRole } from "@/lib/jobs-app/contact-groups";
import { normalisePropertyAddress } from "@/lib/jobs-app/job-place";
import { formatPhone, normalizePhone } from "@/lib/jobs-app/phones";
import { placeholderTenantEmail, placeholderTenantName } from "@/lib/platform/contacts/plan";
import { emailText, notionId, phoneText, plain, relationIds, rollupText, selectName, urlText, type NotionPage } from "@/lib/platform/fields";

export type DryContact = {
  notionId: string;
  name: string;
  phone: string;
  email: string;
  role: ContactRole;
  jobId: string;
  address: string;
  business: "emoro" | "emporo";
  googleContactId: string;
};

export type KnownPerson = {
  notionId: string;
  phone: string;
  email: string;
  where: "google" | "notion";
};

export type ContactDryRow = {
  displayName: string;
  firstName: string;
  suburb: string;
  phone: string;
  email: string;
  business: "Emoro Building" | "Emporo Plumbing";
  role: string;
  notionId: string;
  jobId: string;
  outcome: "would-create" | "no-phone" | "duplicate" | "already-saved";
  duplicate: "" | "phone" | "email" | "both";
  duplicateWhere: "" | "google" | "notion" | "both";
  note: string;
};

export function streetBeforeComma(address: string): string {
  const head = (address.split(",")[0] ?? "").trim();
  return normalisePropertyAddress(head) || head.replace(/\s+/g, " ").trim();
}

export function suburbOf(address: string): string {
  const normalised = normalisePropertyAddress(address);
  return (normalised.split(",")[1] ?? "").trim();
}

/** Australian mobiles only. A landline or a placeholder is not a mobile. */
export function auMobile(phone: string): string {
  const normalised = normalizePhone(phone);
  if (!normalised || !/^\+614\d{8}$/.test(normalised)) return "";
  return formatPhone(normalised);
}

export function contactDisplayName(name: string, address: string, role: ContactRole): string {
  return [name.trim(), streetBeforeComma(address), roleLabel(role)].filter(Boolean).join(" · ");
}

function brand(business: DryContact["business"]): ContactDryRow["business"] {
  return business === "emporo" ? "Emporo Plumbing" : "Emoro Building";
}

function phoneKey(phone: string): string {
  return normalizePhone(phone) ?? "";
}

/**
 * Match a full connections list locally. searchContacts is not used: its index
 * misses contacts that are already in the account, including 04 and +61 forms
 * of the same mobile.
 */
export function googleDirectoryMatch(
  directory: readonly { phones: readonly string[]; emails: readonly string[] }[],
  phone: string,
  email: string,
): "" | "phone" | "email" | "both" {
  const key = phoneKey(phone);
  const mail = placeholderTenantEmail(email) ? "" : email.trim().toLowerCase();
  let phoneHit = false;
  let emailHit = false;
  for (const person of directory) {
    if (key && person.phones.some((value) => phoneKey(value) === key)) phoneHit = true;
    if (mail && person.emails.some((value) => value.trim().toLowerCase() === mail)) emailHit = true;
  }
  if (phoneHit && emailHit) return "both";
  if (phoneHit) return "phone";
  if (emailHit) return "email";
  return "";
}

/**
 * What a later save would create. Matches are by phone, then email, against other Notion pages and Google.
 * Nothing here writes.
 */
/** The job address is a rollup of the property title, not a title on the job itself. */
function addressOf(properties: Record<string, unknown>): string {
  for (const name of ["Property Address (rollup)", "Address Rollup"]) {
    const text = rollupText(properties[name]) || plain(properties[name]);
    if (text) return text;
  }
  return "";
}

function savedGoogleId(properties: Record<string, unknown>): string {
  return plain(properties["Google Contact ID"]) || urlText(properties["Google Contact ID"]);
}

/** Job-linked people only. A contact with no job is left out. Property links are not used. */
export function dryContactsFromPages(business: "emoro" | "emporo", jobs: readonly NotionPage[], contacts: readonly NotionPage[]): DryContact[] {
  const jobName = business === "emoro" ? "Jobs" : "Jobs (Plumbing)";
  const byJob = new Map<string, { address: string }>();
  for (const page of jobs) {
    const id = notionId(page.id);
    if (!id) continue;
    byJob.set(id, { address: addressOf(page.properties ?? {}) });
  }
  const rows: DryContact[] = [];
  for (const page of contacts) {
    const properties = page.properties ?? {};
    const id = notionId(page.id);
    const jobId = relationIds(properties[jobName] ?? properties.Jobs)[0] ?? "";
    if (!id || !jobId || !byJob.has(jobId)) continue;
    rows.push({
      notionId: id,
      name: plain(properties.Name),
      phone: phoneText(properties.Phone),
      email: emailText(properties.Email),
      role: contactRole(selectName(properties.Select)),
      jobId,
      address: byJob.get(jobId)?.address ?? "",
      business,
      googleContactId: savedGoogleId(properties),
    });
  }
  return rows;
}

export function planContactDryRun(rows: readonly DryContact[], known: readonly KnownPerson[]): ContactDryRow[] {
  const planned: ContactDryRow[] = [];
  const seen: KnownPerson[] = known.map((item) => ({ ...item, phone: phoneKey(item.phone), email: item.email.trim().toLowerCase() }));
  for (const row of rows) {
    if (placeholderTenantName(row.name)) continue;
    const phone = auMobile(row.phone);
    const email = placeholderTenantEmail(row.email) ? "" : row.email.trim();
    const key = phoneKey(phone);
    const mail = email.toLowerCase();
    const others = seen.filter((item) => item.notionId !== row.notionId);
    const phoneHit = key ? others.filter((item) => item.phone === key) : [];
    const emailHit = mail ? others.filter((item) => item.email === mail) : [];
    const hits = [...phoneHit, ...emailHit];
    const where = new Set(hits.map((item) => item.where));
    const duplicate = phoneHit.length > 0 && emailHit.length > 0 ? "both" : phoneHit.length > 0 ? "phone" : emailHit.length > 0 ? "email" : "";
    const duplicateWhere = where.size > 1 ? "both" : where.has("google") ? "google" : where.has("notion") ? "notion" : "";
    const outcome = row.googleContactId.trim() ? "already-saved" : !phone ? "no-phone" : duplicate ? "duplicate" : "would-create";
    planned.push({
      displayName: contactDisplayName(row.name, row.address, row.role),
      firstName: row.name.trim().split(/\s+/)[0] ?? "",
      suburb: suburbOf(row.address),
      phone,
      email,
      business: brand(row.business),
      role: roleLabel(row.role),
      notionId: row.notionId,
      jobId: row.jobId,
      outcome,
      duplicate,
      duplicateWhere,
      note: `Added automatically by ORO for ${brand(row.business)}. Notion contact ${row.notionId}`,
    });
    if (key || mail) seen.push({ notionId: row.notionId, phone: key, email: mail, where: "notion" });
  }
  return planned;
}
