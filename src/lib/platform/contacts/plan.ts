import { normalisePropertyAddress } from "@/lib/jobs-app/job-place";
import { formatPhone, normalizePhone } from "@/lib/jobs-app/phones";
import { placeholderContactPhone } from "@/lib/platform/automations/flows";
import { dataStatus } from "@/lib/platform/fields";
import { australianSmsNumber } from "@/lib/sms-link";

export type ContactBusiness = "emoro" | "emporo";

export type TenantInput = {
  notionId: string;
  name: string;
  phone: string;
  email: string;
  role: "tenant" | "owner" | "neighbour" | "other";
  /** Make's saved People API resource, when the contact was already written. */
  googleContactId: string;
};

export type ContactJobInput = {
  id: string;
  business: ContactBusiness;
  title: string;
  address: string;
  description: string;
  status: string;
  tenants: TenantInput[];
  pmName?: string;
  pmAgency?: string;
  pmPhone?: string;
  pmEmail?: string;
};

/** iPhone searches the name, not the address field. The street is the family name. */
export function contactFamilyName(address: string): string {
  return normalisePropertyAddress(address);
}

/** One line, short enough for the company field. Screenshot notes and "please verify" tails are not a company. */
export function contactOrganization(description: string): string {
  let line = description
    .replace(/[\u0000-\u001F]+/g, " ")
    .replace(/created by oro jobs from a screenshot\.?/gi, " ");
  let previous = "";
  while (line !== previous) {
    previous = line;
    line = line
      .replace(/\s*[-–—:]\s*please\s+(?:verify|check|confirm)\b.*$/i, "")
      .replace(/\s+please\s+(?:verify|check|confirm)\s*[.!]?\s*$/i, "");
  }
  line = line.replace(/\s+/g, " ").trim().replace(/[\s\-–—:]+$/g, "").trim();
  if (!line) return "";
  if (line.length <= 80) return line;
  const cut = line.slice(0, 80);
  const space = cut.lastIndexOf(" ");
  return (space > 40 ? cut.slice(0, space) : cut).trim();
}

/** Unknown, Unknow, or Vacant, with any number of trailing stars. */
export function placeholderTenantName(name: string): boolean {
  return /^(unknown|unknow|vacant)(?:\s*\*+)?$/i.test(name.trim());
}

export function placeholderTenantEmail(email: string): boolean {
  const value = email.trim().toLowerCase();
  if (!value) return false;
  if (value === "unknown@gmail.com") return true;
  const local = value.split("@")[0] ?? "";
  return /^(unknown|unknow|vacant)\*?$/.test(local);
}

export type GooglePerson = {
  names: [{ givenName: string; familyName: string }];
  organizations: [{ name: string }];
  phoneNumbers?: [{ value: string }];
  emailAddresses?: [{ value: string }];
};

export type PeopleRequest = {
  method: "POST" | "PATCH";
  url: string;
  body: GooglePerson;
  action: "create" | "update";
  contactId: string;
};

export type PlannedContact = {
  jobId: string;
  jobTitle: string;
  business: ContactBusiness;
  contactId: string;
  action: "create" | "update";
  familyName: string;
  givenName: string;
  organization: string;
  phone: string;
  email: string;
  googleContactId: string;
  tel: string;
  sms: string;
};

export type SkippedContact = {
  jobId: string;
  jobTitle: string;
  name: string;
  reason: string;
};

/**
 * Contacts scope for a later consent. It is not added to the staff login
 * client or the JOBS_GOOGLE login client.
 */
export const peopleApiScope = "https://www.googleapis.com/auth/contacts";

export const peopleScopeNote = "Going live needs https://www.googleapis.com/auth/contacts on a separate consent for the account that owns the phone contacts. The staff login stays openid email. The jobs login stays openid email profile. Neither client is changed here.";

export const contactTriggerNotes = [
  "When a job's status becomes New Work Order, tenants are saved if CONTACTS_AUTOSAVE_LIVE is 1.",
  "When a job is created in the app, tenants are saved if CONTACTS_AUTOSAVE_LIVE is 1.",
  "Make is not changed and Notion is not written. Old contacts stay a dry-run list.",
] as const;

const createUrl = "https://people.googleapis.com/v1/people:createContact";

export function contactSyncWouldRun(input: { created: boolean; status: string }): boolean {
  if (input.created) return true;
  return dataStatus(input.status) === "New Work Order";
}

function usablePhone(phone: string): string {
  const trimmed = phone.trim();
  if (!trimmed || placeholderContactPhone(trimmed)) return "";
  if (!normalizePhone(trimmed)) return "";
  return formatPhone(trimmed);
}

function usableEmail(email: string): string {
  const trimmed = email.trim();
  if (!trimmed || placeholderTenantEmail(trimmed) || !trimmed.includes("@")) return "";
  return trimmed;
}

function personBody(row: Pick<PlannedContact, "givenName" | "familyName" | "organization" | "phone" | "email">): GooglePerson {
  const body: GooglePerson = {
    names: [{ givenName: row.givenName, familyName: row.familyName }],
    organizations: [{ name: row.organization }],
  };
  if (row.phone) body.phoneNumbers = [{ value: row.phone }];
  if (row.email) body.emailAddresses = [{ value: row.email }];
  return body;
}

function requestFor(row: PlannedContact): PeopleRequest {
  if (row.action === "create") {
    return { method: "POST", url: createUrl, body: personBody(row), action: "create", contactId: row.contactId };
  }
  const resource = row.googleContactId.replace(/^\/+/, "");
  const fields = ["names", "organizations", row.phone ? "phoneNumbers" : "", row.email ? "emailAddresses" : ""].filter(Boolean).join(",");
  return {
    method: "PATCH",
    url: `https://people.googleapis.com/v1/${resource}:updateContact?updatePersonFields=${fields}`,
    body: personBody(row),
    action: "update",
    contactId: row.contactId,
  };
}

export type ContactPlan = {
  planned: PlannedContact[];
  skipped: SkippedContact[];
  reformat: PlannedContact[];
  requests: PeopleRequest[];
  executed: false;
  reason: string;
  scope: string;
  scopeNote: string;
  trigger: readonly string[];
};

type Known = { resource: string; phone: string; email: string };

/**
 * One Google person per tenant on the job. Match an existing contact by phone, then by email.
 * A match is an update. Anyone else is a create. Nothing is sent.
 */
export function planTenantContacts(jobs: readonly ContactJobInput[], env: { PLATFORM_AUTOMATION_LIVE?: string } = {}): ContactPlan {
  const planned: PlannedContact[] = [];
  const skipped: SkippedContact[] = [];
  const known: Known[] = [];

  for (const job of jobs) {
    const familyName = contactFamilyName(job.address);
    const organization = contactOrganization(job.description);
    const tenants = job.tenants.filter((tenant) => tenant.role === "tenant");
    for (const tenant of tenants) {
      if (placeholderTenantName(tenant.name)) {
        skipped.push({ jobId: job.id, jobTitle: job.title, name: tenant.name, reason: "placeholder name" });
        continue;
      }
      const phone = usablePhone(tenant.phone);
      const email = usableEmail(tenant.email);
      if (!phone && !email) {
        skipped.push({ jobId: job.id, jobTitle: job.title, name: tenant.name, reason: "no usable phone or email" });
        continue;
      }
      if (!familyName) {
        skipped.push({ jobId: job.id, jobTitle: job.title, name: tenant.name, reason: "no street address" });
        continue;
      }
      const phoneKey = phone ? normalizePhone(phone) ?? "" : "";
      const emailKey = email.toLowerCase();
      const byPhone = phoneKey ? known.find((item) => item.phone === phoneKey) : undefined;
      const byEmail = !byPhone && emailKey ? known.find((item) => item.email === emailKey) : undefined;
      const existing = byPhone ?? byEmail;
      const googleContactId = tenant.googleContactId.trim() || existing?.resource || "";
      const dial = phone ? australianSmsNumber(phone) : null;
      const row: PlannedContact = {
        jobId: job.id,
        jobTitle: job.title,
        business: job.business,
        contactId: tenant.notionId,
        action: googleContactId ? "update" : "create",
        familyName,
        givenName: tenant.name.trim(),
        organization,
        phone,
        email,
        googleContactId,
        tel: dial ? `tel:${dial}` : "",
        sms: dial ? `https://www.orosvc.com/sms?to=${encodeURIComponent(dial)}` : "",
      };
      planned.push(row);
      known.push({ resource: googleContactId || `planned:${phoneKey || emailKey}`, phone: phoneKey, email: emailKey });
    }
  }

  const live = (env.PLATFORM_AUTOMATION_LIVE ?? process.env.PLATFORM_AUTOMATION_LIVE) === "1";
  return {
    planned,
    skipped,
    reformat: planned.filter((row) => row.action === "update"),
    requests: planned.map(requestFor),
    executed: false,
    reason: live ? "The live adapter is not implemented. Google Contacts was not changed." : "Shadow mode is on. Google Contacts was not changed.",
    scope: peopleApiScope,
    scopeNote: peopleScopeNote,
    trigger: contactTriggerNotes,
  };
}

/** Street number, street, suburb, or tenant name. A number does not match inside a longer number. */
export function contactMatches(row: Pick<PlannedContact, "familyName" | "givenName">, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  if (row.givenName.toLowerCase().includes(needle)) return true;
  const family = row.familyName.toLowerCase();
  if (/^\d+$/.test(needle)) return new RegExp(`(^|\\D)${needle}(?!\\d)`).test(family);
  const [street = "", suburb = ""] = family.split(",");
  return street.includes(needle) || suburb.trim().includes(needle);
}
