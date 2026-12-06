import { contactFamilyName, contactOrganization } from "@/lib/platform/contacts/plan";
import { collapseRepeatedName, companyLabel, contactLabel, creationSkipReason, pmIdentity, pmJobTitle, samePartyName, stripParenNotes, testContactSkip, type SavePerson } from "@/lib/platform/contacts/creation-save";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { placeholderContactPhone } from "@/lib/platform/automations/flows";

export const cleanupConfirm = "apply-contacts-cleanup";

/** Kept so older callers still import it. Personal-name exclusions are no longer applied. */
export const personalExclusions: readonly { displayName: string }[] = [];

const janeEmail = "jgao@barryplant.com.au";
const janePhone = "+61419476590";
const janeAgency = "Barry Plant Eastern Group";

export const testContactsToDelete = [
  "TEST Lumi Contact · TEST – 1 Test Street, Testville · Tenant",
  "99 TEST Wo-Guard St, Testville VIC 3000 / TEST Tenant (shortcut test)",
  "1/31 George St, Bentleigh East / Tenants",
] as const;

const woGuardPhone = "+61491570156";
const georgePhone = "+61430016655";

export const backfillSince = "2026-11-23";

export type ContactShape = { givenName: string; familyName: string; labels: string[] };

export type CleanupContact = {
  resourceName: string;
  displayName: string;
  givenName: string;
  familyName: string;
  organization: string;
  /** Job title on the primary organisation, when the directory read included it. */
  organizationTitle?: string;
  phones: string[];
  emails: string[];
  labels: string[];
  /** Existing contact-group resource names, including ones already on the person. */
  groupIds?: string[];
  note?: string;
};

export type CleanupPerson = {
  role: "tenant" | "pm" | "owner";
  name: string;
  phone: string;
  email: string;
  address: string;
  agency?: string;
  description?: string;
  createdAt?: string;
  /** Companies whose jobs this person is linked to. A person on both gets both. */
  companies?: ("emoro" | "emporo")[];
};

export type HistoryJob = {
  address: string;
  description?: string;
  createdAt?: string;
  agency?: string;
  business?: "emoro" | "emporo";
  companies?: ("emoro" | "emporo")[];
  tenants: { name: string; phone: string; email: string; role?: "tenant" | "owner" }[];
  pm?: { name: string; phone: string; email: string; agency?: string };
};

export type CleanupRequest = {
  method: "POST" | "PATCH" | "DELETE";
  url: string;
  body: Record<string, unknown> | null;
};

export type CleanupAction = {
  action: "reformat" | "merge" | "backfill" | "label" | "delete";
  resourceName: string;
  displayName: string;
  detail: string;
  phones: string[];
  before: ContactShape;
  after: ContactShape;
  request: CleanupRequest | null;
  /** Other Google contacts folded into this one. */
  extraResourceNames?: string[];
  /** The one duplicate a confirmed apply may delete. Empty when it must stay. */
  deleteResourceName?: string;
};

export type UnmatchedContact = ContactShape & {
  resourceName: string;
  displayName: string;
  note: "unmatched, left as is";
};

export type CleanupReport = {
  excluded: string[];
  /** Contacts held back by the address list. Names are not included. */
  excludedByAddress: number;
  untouched: number;
  unmatched: UnmatchedContact[];
  actions: CleanupAction[];
  skipped: { name: string; reason: string }[];
  /** Contacts that will gain each company label. Existing labels are not removed. */
  companyLabelCounts: { "Emoro Building": number; "Emporo Plumbing": number };
};

export function cleanupMayApply(input: { apply?: unknown; confirm?: unknown }): boolean {
  return input.apply === 1 && input.confirm === cleanupConfirm;
}

function tidy(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function stripTenantSuffix(name: string): string {
  return stripParenNotes(name);
}

function displayOf(person: Pick<CleanupContact, "displayName" | "givenName" | "familyName">): string {
  return tidy(person.displayName || [person.givenName, person.familyName].filter(Boolean).join(" / "));
}

export function isExcludedContact(person: Pick<CleanupContact, "displayName" | "givenName" | "familyName" | "resourceName">): boolean {
  return personalExclusions.some((item) => displayOf(person) === item.displayName);
}

function contactBlob(person: Pick<CleanupContact, "displayName" | "givenName" | "familyName" | "organization">): string {
  return tidy(`${person.displayName} ${person.givenName} ${person.familyName} ${person.organization}`);
}

function isBlankContact(person: CleanupContact): boolean {
  const named = tidy(`${person.displayName} ${person.givenName} ${person.familyName}`);
  return !named && !person.phones.some((phone) => phone.trim()) && !person.emails.some((email) => email.trim());
}

/** Address list. Matched contacts are counted and otherwise left out of the report. */
export function isAddressListed(person: Pick<CleanupContact, "displayName" | "givenName" | "familyName" | "organization" | "phones">, people: readonly Pick<CleanupPerson, "name" | "phone" | "address">[] = []): boolean {
  const blob = contactBlob(person);
  if (/12\s+burgundy\s+(?:dr|drive)\b/i.test(blob) && /doncaster/i.test(blob)) return true;
  const dials = person.phones.map((phone) => phoneKey(phone)).filter(Boolean);
  if ((/sharton|sharon/i.test(blob) && /white/i.test(blob) && dials.some((phone) => phone.endsWith("330"))) || (/interlandi|morgana/i.test(blob) && dials.some((phone) => phone.endsWith("148")))) return true;
  if (people.some((item) => isListedAddress(item.address) && dials.includes(phoneKey(item.phone)))) return true;
  return false;
}

export function isListedAddress(address: string): boolean {
  return /12\s+burgundy\s+(?:dr|drive)\b/i.test(address) && /doncaster/i.test(address);
}

function isHelenLandlord(person: CleanupContact): boolean {
  return /helen/i.test(contactBlob(person)) && contactBlob(person).includes("干妈客户");
}

function helenNames(person: CleanupContact): { givenName: string; familyName: string } {
  const given = stripParenNotes(person.givenName);
  const family = stripParenNotes(person.familyName);
  const display = stripParenNotes(person.displayName);
  let familyName = /^helen$/i.test(family) ? "" : family;
  if (!familyName && given && !/^helen$/i.test(given)) familyName = tidy(given.replace(/^helen\s+/i, ""));
  if (!familyName && display && !/^helen$/i.test(display)) familyName = tidy(display.replace(/^helen\s+/i, ""));
  familyName = stripParenNotes(familyName);
  if (familyName.toLowerCase() === "helen") familyName = "";
  return { givenName: "Helen", familyName };
}

function isJanePm(person: CleanupContact): boolean {
  if (person.emails.some((email) => email.trim().toLowerCase() === janeEmail)) return true;
  if (person.phones.some((phone) => phoneKey(phone) === janePhone)) return true;
  const blob = contactBlob(person);
  if (blob.toLowerCase().includes(janeEmail)) return true;
  return /jane\s+gao/i.test(blob);
}

const testMarker = /\btest\b|\btestville\b|\bfake\s+avenue\b|\bfaketown\b/i;

export function hasTestMarker(person: Pick<CleanupContact, "displayName" | "givenName" | "familyName">): boolean {
  return testMarker.test(`${person.displayName} ${person.givenName} ${person.familyName}`);
}

export function canDeleteTest(person: Pick<CleanupContact, "displayName" | "givenName" | "familyName" | "phones">): boolean {
  return isNamedTestContact(person) || hasTestMarker(person);
}

const windowDoorNote = "Window & door repairs";

function isStewartTrade(name: string, phones: readonly string[]): boolean {
  const blob = name;
  if (!/stewart/i.test(blob)) return false;
  return /window\s*door/i.test(blob) || phones.some((phone) => phoneKey(phone).endsWith("002"));
}

function tenantGivenName(name: string): string {
  const withoutTrade = name.replace(/\uFF08/g, "(").replace(/\uFF09/g, ")").replace(/\(\s*window\s*door\s*\)/gi, " ");
  return collapseRepeatedName(stripTenantSuffix(withoutTrade));
}

function appendNote(existing: string, line: string): string {
  const current = existing.trim();
  if (!line) return current;
  if (current.toLowerCase().includes(line.toLowerCase())) return current;
  return current ? `${current}\n${line}` : line;
}

function isDankaOwner(name: string, address: string): boolean {
  return /danka\s+simic/i.test(name) && /thiele/i.test(address) && /doncaster/i.test(address);
}

function phoneKey(phone: string): string {
  const trimmed = phone.trim();
  if (!trimmed || /[A-Za-z\u3400-\u9fff]/.test(trimmed) || placeholderContactPhone(trimmed)) return "";
  return normalizePhone(trimmed) ?? "";
}

function writtenPhones(values: readonly string[]): string[] {
  return [...new Set(values.map((phone) => phoneKey(phone)).filter(Boolean))];
}

function emailKey(email: string): string {
  const trimmed = email.trim().toLowerCase();
  return trimmed.includes("@") ? trimmed : "";
}

const streetWord = /\b(st|street|rd|road|ave|avenue|av|dr|drive|ct|court|pl|place|cres|crescent|pde|parade|ln|lane|way|grove|close|tce|terrace|blvd|boulevard|hwy|highway)\b/i;

/** A street, a suburb such as Vermont South, or an old "(Tenant)" family name. */
export function isAddressFirst(person: Pick<CleanupContact, "givenName" | "familyName">): boolean {
  const given = tidy(person.givenName);
  const family = tidy(person.familyName);
  if (/\(\s*tenant\s*\)/i.test(family) || /\(\s*tenant\s*\)/i.test(given)) return true;
  if (!given) return false;
  const place = /\d/.test(given) || given.includes(",") || streetWord.test(given) || /\b(north|south|east|west)\b/i.test(given);
  if (!place) return false;
  const familyPerson = stripTenantSuffix(family);
  return Boolean(familyPerson) && !/^\d/.test(familyPerson);
}

export function isNamedTestContact(person: Pick<CleanupContact, "displayName" | "givenName" | "familyName" | "phones">): boolean {
  const display = tidy(person.displayName);
  const joined = tidy([person.givenName, person.familyName].filter(Boolean).join(" / "));
  if (testContactsToDelete.some((name) => display === name || joined === name || tidy(person.givenName) === name)) return true;
  const phones = new Set(person.phones.map((phone) => phoneKey(phone)).filter(Boolean));
  const blob = `${tidy(person.givenName)} ${tidy(person.familyName)} ${display}`;
  if (/TEST Lumi Contact/i.test(blob) && /Testville/.test(blob) && /Tenant/i.test(blob)) return true;
  if (phones.has(woGuardPhone) && /Wo-Guard/i.test(blob) && /TEST Tenant/i.test(blob)) return true;
  if (phones.has(georgePhone) && /George St, Bentleigh East/i.test(blob) && /\bTenants\b/.test(blob)) return true;
  return false;
}

function labelFor(role: CleanupPerson["role"]): string {
  if (role === "pm") return contactLabel.pm;
  if (role === "owner") return contactLabel.owner;
  return contactLabel.tenant;
}

function labelsFor(role: CleanupPerson["role"], name: string, address: string, phones: readonly string[]): string[] {
  if (isDankaOwner(name, address)) return [contactLabel.owner];
  const labels = [labelFor(role)];
  if (isStewartTrade(name, phones)) {
    if (!labels.includes(contactLabel.tenant)) labels.unshift(contactLabel.tenant);
    if (!labels.includes(contactLabel.trade)) labels.push(contactLabel.trade);
  }
  return labels;
}

function hasLabel(person: Pick<CleanupContact, "labels" | "groupIds">, label: string, groups: Record<string, string>): boolean {
  if (person.labels.some((item) => item.trim().toLowerCase() === label.toLowerCase())) return true;
  const id = groups[label] ?? "";
  return Boolean(id) && (person.groupIds ?? []).includes(id);
}

export function membershipBody(existingIds: readonly string[], label: string | readonly string[], groups: Record<string, string>): { contactGroupMembership: { contactGroupResourceName: string } }[] {
  const wanted = typeof label === "string" ? [label] : label;
  const ids = [...existingIds.filter(Boolean)];
  for (const name of wanted) {
    const id = groups[name] ?? "";
    if (id) {
      if (!ids.includes(id)) ids.push(id);
    } else if (!ids.some((item) => item.includes(encodeURIComponent(name)))) {
      ids.push(`contactGroups/pending/${encodeURIComponent(name)}`);
    }
  }
  return ids.map((resourceName) => ({ contactGroupMembership: { contactGroupResourceName: resourceName } }));
}

function companyLabelsForContact(contact: CleanupContact, people: readonly CleanupPerson[]): string[] {
  const labels: string[] = [];
  for (const person of people) {
    if (!matchPeople(contact, [person])) continue;
    for (const label of companyLabelsFor(person)) {
      if (!labels.includes(label)) labels.push(label);
    }
  }
  return labels;
}

function countCompanyLabels(actions: readonly CleanupAction[]): { "Emoro Building": number; "Emporo Plumbing": number } {
  const counts = { "Emoro Building": 0, "Emporo Plumbing": 0 };
  for (const action of actions) {
    if (action.action === "delete") continue;
    for (const name of [companyLabel.emoro, companyLabel.emporo] as const) {
      if (action.after.labels.includes(name) && !action.before.labels.includes(name)) counts[name] += 1;
    }
  }
  return counts;
}

function matchPeople(person: CleanupContact, known: readonly CleanupPerson[]): CleanupPerson | undefined {
  const dials = person.phones.map(phoneKey).filter(Boolean);
  if (dials.length > 0) {
    const byPhone = known.find((item) => dials.includes(phoneKey(item.phone)));
    if (byPhone) return byPhone;
  }
  const mails = person.emails.map(emailKey).filter(Boolean);
  if (mails.length === 0) return undefined;
  return known.find((item) => mails.includes(emailKey(item.email)));
}

function shape(person: Pick<CleanupContact, "givenName" | "familyName" | "labels">, labels = person.labels): ContactShape {
  return { givenName: person.givenName, familyName: person.familyName, labels: [...labels] };
}

function withLabel(labels: readonly string[], label: string): string[] {
  return withLabels(labels, [label]);
}

function withLabels(labels: readonly string[], add: readonly string[]): string[] {
  const next = [...labels];
  for (const label of add) {
    if (!next.some((item) => item.toLowerCase() === label.toLowerCase())) next.push(label);
  }
  return next;
}

export type HistoryRecords = {
  jobs: readonly { notionId: string; description: string; address: string; propertyId: string; customerId: string; createdAt: string; contactIds: string[]; business?: string }[];
  contacts: readonly { notionId: string; name: string; phone: string; email: string; role: string; jobIds: string[] }[];
  customers: readonly { notionId: string; name: string; phone: string; email: string }[];
  properties: readonly { notionId: string; address: string }[];
};

/** Tenants and owners linked on the job, plus the customer as the property manager. */
export function historyFromRecords(input: HistoryRecords): HistoryJob[] {
  const properties = new Map(input.properties.map((row) => [row.notionId, row.address]));
  const contacts = new Map(input.contacts.map((row) => [row.notionId, row]));
  const customers = new Map(input.customers.map((row) => [row.notionId, row]));
  return input.jobs.map((job) => {
    const linked = new Set(job.contactIds);
    for (const contact of input.contacts) {
      if (contact.jobIds.includes(job.notionId)) linked.add(contact.notionId);
    }
    const tenants = [...linked].flatMap((id) => {
      const contact = contacts.get(id);
      if (!contact || (contact.role !== "tenant" && contact.role !== "owner")) return [];
      return [{ name: contact.name, phone: contact.phone, email: contact.email, role: contact.role as "tenant" | "owner" }];
    });
    const customer = customers.get(job.customerId);
    const business = job.business === "emoro" || job.business === "emporo" ? job.business : undefined;
    return {
      address: job.address || properties.get(job.propertyId) || "",
      description: job.description,
      createdAt: job.createdAt,
      business,
      tenants,
      pm: customer ? { name: customer.name, phone: customer.phone, email: customer.email, agency: customer.name } : undefined,
    };
  });
}

/** Turn every past job into tenants, owners, and property managers. No date cutoff and no length cap. */
function jobCompanies(job: HistoryJob): ("emoro" | "emporo")[] {
  const names = [...(job.companies ?? [])];
  if ((job.business === "emoro" || job.business === "emporo") && !names.includes(job.business)) names.push(job.business);
  return names;
}

function unionCompanies(current: readonly ("emoro" | "emporo")[] | undefined, extra: readonly ("emoro" | "emporo")[] | undefined): ("emoro" | "emporo")[] {
  const names = [...(current ?? [])];
  for (const company of extra ?? []) {
    if (!names.includes(company)) names.push(company);
  }
  return names;
}

export function companyLabelsFor(person: Pick<CleanupPerson, "companies">): string[] {
  const labels: string[] = [];
  for (const company of person.companies ?? []) {
    const label = company === "emporo" ? companyLabel.emporo : company === "emoro" ? companyLabel.emoro : "";
    if (label && !labels.includes(label)) labels.push(label);
  }
  return labels;
}

export function peopleFromHistory(jobs: readonly HistoryJob[]): CleanupPerson[] {
  const people: CleanupPerson[] = [];
  const byKey = new Map<string, CleanupPerson>();
  function add(person: CleanupPerson) {
    const key = phoneKey(person.phone) || emailKey(person.email) || `${person.role}:${stripTenantSuffix(person.name).toLowerCase()}:${person.address.toLowerCase()}`;
    if (!key) return;
    const found = byKey.get(key);
    if (found) {
      found.companies = unionCompanies(found.companies, person.companies);
      return;
    }
    const saved = { ...person, name: stripTenantSuffix(person.name), companies: unionCompanies(person.companies, []) };
    byKey.set(key, saved);
    people.push(saved);
  }
  for (const job of jobs) {
    const companies = jobCompanies(job);
    for (const tenant of job.tenants) {
      const role = tenant.role === "owner" ? "owner" : "tenant";
      add({
        role,
        name: tenant.name,
        phone: tenant.phone,
        email: tenant.email,
        address: job.address,
        description: job.description ?? "",
        createdAt: job.createdAt ?? "",
        companies,
      });
    }
    if (job.pm && (job.pm.name.trim() || job.pm.phone.trim() || job.pm.email.trim())) {
      add({
        role: "pm",
        name: job.pm.name,
        phone: job.pm.phone,
        email: job.pm.email,
        address: job.address,
        agency: job.pm.agency || job.agency || "",
        description: job.description ?? "",
        createdAt: job.createdAt ?? "",
        companies,
      });
    }
  }
  return people;
}

export function mergePeople(...lists: readonly (readonly CleanupPerson[])[]): CleanupPerson[] {
  return peopleFromHistory(lists.flat().map((person) => ({
    address: person.address,
    description: person.description,
    createdAt: person.createdAt,
    agency: person.agency,
    companies: person.companies,
    tenants: person.role === "pm" ? [] : [{ name: person.name, phone: person.phone, email: person.email, role: person.role }],
    pm: person.role === "pm" ? { name: person.name, phone: person.phone, email: person.email, agency: person.agency } : undefined,
  })));
}

function deleteAction(person: CleanupContact, detail: string): CleanupAction {
  const resource = person.resourceName.replace(/^\/+/, "");
  return {
    action: "delete",
    resourceName: person.resourceName,
    displayName: displayOf(person),
    detail,
    phones: person.phones,
    before: shape(person),
    after: { givenName: "", familyName: "", labels: [] },
    request: resource ? { method: "DELETE", url: `https://people.googleapis.com/v1/${resource}:deleteContact`, body: null } : null,
  };
}

/** Primary organisation, otherwise the first one that has a name or title. */
export function primaryOrg(person: unknown): { name: string; title: string } {
  if (!person || typeof person !== "object" || !Array.isArray((person as { organizations?: unknown }).organizations)) return { name: "", title: "" };
  const orgs = ((person as { organizations: unknown[] }).organizations).flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as { name?: unknown; title?: unknown; metadata?: { primary?: unknown } };
    return [{ name: typeof row.name === "string" ? row.name.trim() : "", title: typeof row.title === "string" ? row.title.trim() : "", primary: row.metadata?.primary === true }];
  });
  const chosen = orgs.find((item) => item.primary && (item.name || item.title)) ?? orgs.find((item) => item.name || item.title);
  return { name: chosen?.name ?? "", title: chosen?.title ?? "" };
}

function orgField(name: string, title = ""): { name: string; title?: string; metadata: { primary: true } }[] {
  return [{ name, ...(title ? { title } : {}), metadata: { primary: true } }];
}

function mergePlan(extras: readonly CleanupContact[], keeper: string, people: readonly CleanupPerson[]): { extraResourceNames: string[]; deleteResourceName: string; detail: string } {
  const extraResourceNames = extras.map((item) => item.resourceName);
  const copied = `Copy fields onto ${keeper}.`;
  if (extraResourceNames.length > 1) return { extraResourceNames, deleteResourceName: "", detail: `${copied} Not deleted: more than one duplicate.` };
  if (extraResourceNames.length === 1 && isAddressListed(extras[0]!, people)) return { extraResourceNames, deleteResourceName: "", detail: `${copied} Not deleted: address exclusion list.` };
  if (extraResourceNames.length === 1) return { extraResourceNames, deleteResourceName: extraResourceNames[0]!, detail: `${copied} Would delete ${extraResourceNames[0]}.` };
  return { extraResourceNames, deleteResourceName: "", detail: copied };
}

/** Only people matched by phone or email are changed. Nothing is written here. */
export function planContactCleanup(input: { directory: readonly CleanupContact[]; people: readonly CleanupPerson[]; groups?: Record<string, string> }): CleanupReport {
  const groups = input.groups ?? {};
  const excluded: string[] = [];
  const unmatched: UnmatchedContact[] = [];
  const actions: CleanupAction[] = [];
  const skipped: { name: string; reason: string }[] = [];
  let untouched = 0;
  let excludedByAddress = 0;
  const buckets = new Map<string, CleanupContact[]>();
  const janes: CleanupContact[] = [];
  const helens: CleanupContact[] = [];

  for (const person of input.directory) {
    if (isBlankContact(person)) {
      skipped.push({ name: "(blank)", reason: "blank" });
      continue;
    }
    if (isAddressListed(person, input.people)) {
      excludedByAddress += 1;
      continue;
    }
    if (isHelenLandlord(person)) {
      helens.push(person);
      continue;
    }
    if (isJanePm(person)) {
      janes.push(person);
      continue;
    }
    const known = matchPeople(person, input.people);
    if (known && isListedAddress(known.address)) {
      excludedByAddress += 1;
      continue;
    }
    if (isNamedTestContact(person) || (!known && hasTestMarker(person))) {
      actions.push(deleteAction(person, isNamedTestContact(person) ? "Named test contact." : "Unmatched test contact."));
      continue;
    }
    if (!known) {
      if (isAddressFirst(person)) unmatched.push({ resourceName: person.resourceName, displayName: displayOf(person), ...shape(person), note: "unmatched, left as is" });
      else untouched += 1;
      continue;
    }
    const key = phoneKey(known.phone) || emailKey(known.email) || person.resourceName;
    const list = buckets.get(key) ?? [];
    list.push(person);
    buckets.set(key, list);
  }

  if (janes.length > 0) {
    const keeper = janes.find((item) => item.emails.some((email) => email.trim().toLowerCase() === janeEmail))
      ?? janes.find((item) => contactBlob(item).toLowerCase().includes(janeEmail))
      ?? janes[0]!;
    const phones = writtenPhones([...janes.flatMap((item) => item.phones), janePhone]);
    const emails = [...new Set([...janes.flatMap((item) => item.emails), janeEmail].map((email) => emailKey(email)).filter(Boolean))];
    const label = contactLabel.pm;
    const companyWanted = companyLabelsForContact(keeper, input.people);
    const labels = [label, ...companyWanted];
    const memberships = membershipBody(keeper.groupIds ?? [], labels, groups);
    const extras = janes.filter((item) => item.resourceName !== keeper.resourceName);
    const merged = mergePlan(extras, keeper.resourceName, input.people);
    const nameReady = tidy(stripParenNotes(keeper.givenName)).toLowerCase() === "jane" && tidy(stripParenNotes(keeper.familyName)).toLowerCase() === "gao";
    const orgReady = tidy(keeper.organization) === janeAgency && tidy(keeper.organizationTitle ?? "") === pmJobTitle;
    const phoneReady = writtenPhones(keeper.phones).includes(janePhone);
    const emailReady = !janeEmail || keeper.emails.some((email) => emailKey(email) === janeEmail);
    const missingCompany = companyWanted.filter((name) => !hasLabel(keeper, name, groups));
    const roleReady = extras.length === 0 && nameReady && hasLabel(keeper, label, groups) && orgReady && phoneReady && emailReady;
    if (roleReady && missingCompany.length === 0) {
      // Jane is already saved. A missing company label is added below; nothing else is rewritten.
    } else if (roleReady) {
      actions.push({
        action: "label",
        resourceName: keeper.resourceName,
        displayName: displayOf(keeper),
        detail: missingCompany.join(", "),
        phones: keeper.phones,
        before: shape(keeper),
        after: { givenName: keeper.givenName, familyName: keeper.familyName, labels: withLabels(keeper.labels, missingCompany) },
        request: {
          method: "PATCH",
          url: `https://people.googleapis.com/v1/${keeper.resourceName.replace(/^\/+/, "")}:updateContact?updatePersonFields=memberships`,
          body: { memberships: membershipBody(keeper.groupIds ?? [], missingCompany, groups) },
        },
      });
    } else {
    actions.push({
      action: extras.length > 0 ? "merge" : "reformat",
      resourceName: keeper.resourceName,
      displayName: displayOf(keeper),
      detail: extras.length > 0 ? merged.detail : [label, ...missingCompany].join(", "),
      extraResourceNames: merged.extraResourceNames,
      deleteResourceName: merged.deleteResourceName,
      phones: keeper.phones,
      before: shape(keeper),
      after: { givenName: "Jane", familyName: "Gao", labels: withLabels(keeper.labels, labels) },
      request: {
        method: "PATCH",
        url: `https://people.googleapis.com/v1/${keeper.resourceName.replace(/^\/+/, "")}:updateContact?updatePersonFields=names,organizations,phoneNumbers,emailAddresses,memberships`,
        body: {
          names: [{ givenName: "Jane", familyName: "Gao" }],
          organizations: orgField(janeAgency, pmJobTitle),
          phoneNumbers: phones.map((value) => ({ value })),
          emailAddresses: emails.map((value) => ({ value })),
          memberships,
        },
      },
    });
    }
  }

  for (const person of helens) {
    const names = helenNames(person);
    const label = contactLabel.owner;
    const memberships = membershipBody(person.groupIds ?? [], label, groups);
    actions.push({
      action: "reformat",
      resourceName: person.resourceName,
      displayName: displayOf(person),
      detail: label,
      phones: person.phones,
      before: shape(person),
      after: { givenName: names.givenName, familyName: names.familyName, labels: withLabel(person.labels, label) },
      request: {
        method: "PATCH",
        url: `https://people.googleapis.com/v1/${person.resourceName.replace(/^\/+/, "")}:updateContact?updatePersonFields=names,memberships`,
        body: { names: [{ givenName: names.givenName, familyName: names.familyName }], memberships },
      },
    });
  }

  for (const [key, list] of buckets) {
    const known = input.people.find((item) => phoneKey(item.phone) === key || emailKey(item.email) === key);
    if (!known) continue;
    const keeper = list.find((item) => item.emails.some((email) => emailKey(email))) ?? list[0]!;
    const phonesForRole = [...keeper.phones, ...list.flatMap((item) => item.phones), known.phone];
    const roleName = `${known.name} ${keeper.givenName} ${keeper.familyName} ${keeper.displayName}`;
    const skipCompany = testContactSkip({ name: `${known.name} ${keeper.givenName} ${keeper.familyName}`, address: `${known.address} ${keeper.familyName}`, organization: known.description, phone: known.phone || keeper.phones[0] });
    const labels = [...labelsFor(known.role, `${known.name} ${roleName}`, `${known.address} ${roleName}`, phonesForRole), ...(skipCompany ? [] : companyLabelsFor(known))];
    const pm = known.role === "pm" && labels.includes(contactLabel.pm) && !labels.includes(contactLabel.trade);
    const collapsed = tenantGivenName(known.name);
    const identity = pm ? pmIdentity(collapsed, known.agency ?? "") : null;
    const givenName = identity ? identity.givenName : collapsed;
    const familyName = identity ? identity.familyName : contactFamilyName(known.address);
    const organization = identity ? identity.organization : contactOrganization(known.description ?? "");
    const title = pm ? pmJobTitle : "";
    const currentOrg = tidy(keeper.organization);
    const orgChanged = currentOrg !== organization && (organization !== "" || contactOrganization(currentOrg) !== currentOrg);
    const nameChanged = tidy(stripParenNotes(keeper.givenName)).toLowerCase() !== givenName.toLowerCase() || tidy(stripParenNotes(keeper.familyName)).toLowerCase() !== familyName.toLowerCase() || orgChanged;
    const needsLabel = labels.some((label) => !hasLabel(keeper, label, groups));
    const stewart = labels.includes(contactLabel.trade) && /stewart/i.test(roleName);
    const note = stewart ? appendNote(keeper.note ?? "", windowDoorNote) : (keeper.note ?? "");
    const noteChanged = stewart && note !== tidy(keeper.note ?? "");
    const extras = list.filter((item) => item.resourceName !== keeper.resourceName);
    if (!nameChanged && !needsLabel && !noteChanged && extras.length === 0) continue;
    const phones = writtenPhones(phonesForRole);
    const emails = [...new Set([...keeper.emails, ...list.flatMap((item) => item.emails), known.email].map((email) => emailKey(email)).filter(Boolean))];
    const memberships = membershipBody(keeper.groupIds ?? [], labels, groups);
    const writeNames = nameChanged || extras.length > 0;
    const after = {
      givenName: writeNames ? givenName : keeper.givenName,
      familyName: writeNames ? familyName : keeper.familyName,
      labels: withLabels(keeper.labels, labels),
    };
    const resource = keeper.resourceName.replace(/^\/+/, "");
    const addedLabels = labels.filter((label) => !hasLabel(keeper, label, groups));
    const action = extras.length > 0 ? "merge" : nameChanged ? "reformat" : "label";
    const fields = [
      writeNames ? "names" : "",
      writeNames ? "organizations" : "",
      writeNames && phones.length ? "phoneNumbers" : "",
      writeNames && emails.length ? "emailAddresses" : "",
      "memberships",
      noteChanged ? "biographies" : "",
    ].filter(Boolean).join(",");
    const body: Record<string, unknown> = { memberships };
    if (writeNames) {
      body.names = [{ givenName, familyName }];
      body.organizations = orgField(organization, title);
      if (phones.length > 0) body.phoneNumbers = phones.map((value) => ({ value }));
      if (emails.length > 0) body.emailAddresses = emails.map((value) => ({ value }));
    }
    if (noteChanged) body.biographies = [{ value: note, contentType: "TEXT_PLAIN" }];
    actions.push({
      action,
      resourceName: keeper.resourceName,
      displayName: extras[0] ? displayOf(extras[0]) : displayOf(keeper),
      detail: extras.length > 0 ? mergePlan(extras, keeper.resourceName, input.people).detail : action === "label" ? addedLabels.join(", ") : `${givenName} / ${familyName} / ${organization}${addedLabels.some((label) => label === companyLabel.emoro || label === companyLabel.emporo) ? ` ${addedLabels.filter((label) => label === companyLabel.emoro || label === companyLabel.emporo).join(", ")}` : ""}`,
      extraResourceNames: extras.map((item) => item.resourceName),
      deleteResourceName: mergePlan(extras, keeper.resourceName, input.people).deleteResourceName,
      phones,
      before: shape(extras[0] ?? keeper),
      after,
      request: { method: "PATCH", url: `https://people.googleapis.com/v1/${resource}:updateContact?updatePersonFields=${fields}`, body },
    });
  }

  for (const person of input.people) {
    if (isListedAddress(person.address)) continue;
    if (!person.createdAt || person.createdAt < backfillSince) continue;
    if (person.role === "pm" && samePartyName(person.name, person.agency ?? "")) {
      skipped.push({ name: person.name, reason: "agency name" });
      continue;
    }
    const save: SavePerson = { role: person.role, name: person.name, phone: person.phone, email: person.email };
    const job = { title: person.address, address: person.address, description: person.description ?? "" };
    const testContact = testContactSkip({ name: person.name, address: person.address, organization: person.description, phone: person.phone });
    if (testContact) {
      skipped.push({ name: person.name, reason: testContact });
      continue;
    }
    const reason = creationSkipReason(save, job);
    if (reason) {
      skipped.push({ name: person.name, reason });
      continue;
    }
    const already = input.directory.some((item) => !isBlankContact(item) && !isAddressListed(item, input.people) && matchPeople(item, [person]));
    if (already) continue;
    const collapsed = tenantGivenName(person.name);
    const labels = [...labelsFor(person.role, person.name, person.address, [person.phone]), ...companyLabelsFor(person)];
    const pm = person.role === "pm" && labels.includes(contactLabel.pm) && !labels.includes(contactLabel.trade);
    const identity = pm ? pmIdentity(collapsed, person.agency ?? "") : null;
    const givenName = identity ? identity.givenName : collapsed;
    const familyName = identity ? identity.familyName : contactFamilyName(person.address);
    const organization = identity ? identity.organization : contactOrganization(person.description ?? "");
    const phone = phoneKey(person.phone);
    const email = emailKey(person.email);
    const memberships = membershipBody([], labels, groups);
    const note = labels.includes(contactLabel.trade) && /stewart/i.test(person.name) ? windowDoorNote : "";
    actions.push({
      action: "backfill",
      resourceName: "",
      displayName: givenName,
      detail: `${person.role} since ${person.createdAt} at ${familyName || person.address}`,
      phones: phone ? [phone] : [],
      before: { givenName: "", familyName: "", labels: [] },
      after: { givenName, familyName, labels },
      request: {
        method: "POST",
        url: "https://people.googleapis.com/v1/people:createContact",
        body: {
          names: [{ givenName, familyName }],
          organizations: orgField(organization, pm ? pmJobTitle : ""),
          memberships,
          ...(note ? { biographies: [{ value: note, contentType: "TEXT_PLAIN" }] } : {}),
          ...(phone ? { phoneNumbers: [{ value: phone }] } : {}),
          ...(email ? { emailAddresses: [{ value: email }] } : {}),
        },
      },
    });
  }
  return { excluded, excludedByAddress, untouched, unmatched, actions, skipped, companyLabelCounts: countCompanyLabels(actions) };
}

export function contactsFromPayload(payload: { connections?: unknown[] }, groupNames: Record<string, string> = {}): CleanupContact[] {
  const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
  return (payload.connections ?? []).flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const person = item as Record<string, unknown>;
    const names = Array.isArray(person.names) ? person.names[0] as Record<string, unknown> | undefined : undefined;
    const resourceName = text(person.resourceName);
    if (!resourceName) return [];
    const phones = Array.isArray(person.phoneNumbers) ? person.phoneNumbers.flatMap((phone) => {
      if (!phone || typeof phone !== "object") return [];
      const row = phone as { canonicalForm?: unknown; value?: unknown };
      return [text(row.canonicalForm), text(row.value)].filter(Boolean);
    }) : [];
    const emails = Array.isArray(person.emailAddresses) ? person.emailAddresses.flatMap((email) => {
      if (!email || typeof email !== "object") return [];
      return [text((email as { value?: unknown }).value)].filter(Boolean);
    }) : [];
    const groupIds = Array.isArray(person.memberships) ? person.memberships.flatMap((membership) => {
      if (!membership || typeof membership !== "object") return [];
      const group = (membership as { contactGroupMembership?: { contactGroupResourceName?: unknown } }).contactGroupMembership;
      return [text(group?.contactGroupResourceName)].filter(Boolean);
    }) : [];
    const labels = groupIds.flatMap((id) => {
      const name = groupNames[id] ?? "";
      return name && name !== "myContacts" ? [name] : [];
    });
    const org = primaryOrg(person);
    const bio = Array.isArray(person.biographies) ? person.biographies[0] as { value?: unknown } | undefined : undefined;
    return [{
      resourceName,
      displayName: text(names?.displayName),
      givenName: text(names?.givenName),
      familyName: text(names?.familyName),
      organization: org.name,
      organizationTitle: org.title,
      phones,
      emails,
      labels,
      groupIds,
      note: text(bio?.value),
    }];
  });
}

export function groupsByName(resourceToName: Record<string, string>): Record<string, string> {
  const byName: Record<string, string> = {};
  for (const [resource, name] of Object.entries(resourceToName)) if (name) byName[name] = resource;
  return byName;
}

export function groupNamesFromPayload(payload: { contactGroups?: unknown[] }): Record<string, string> {
  const names: Record<string, string> = {};
  const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
  for (const item of payload.contactGroups ?? []) {
    if (!item || typeof item !== "object") continue;
    const row = item as { resourceName?: unknown; name?: unknown };
    const resource = text(row.resourceName);
    const name = text(row.name);
    if (resource && name) names[resource] = name;
  }
  return names;
}

/** Replace pending label ids with real contact-group resources before a confirmed apply. */
export function assignPendingGroups(body: Record<string, unknown> | null, groups: Record<string, string>): Record<string, unknown> | null {
  if (!body || !Array.isArray(body.memberships)) return body;
  const memberships = body.memberships.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const resource = (item as { contactGroupMembership?: { contactGroupResourceName?: unknown } }).contactGroupMembership?.contactGroupResourceName;
    const current = typeof resource === "string" ? resource : "";
    if (!current.startsWith("contactGroups/pending/")) return [item];
    const label = decodeURIComponent(current.slice("contactGroups/pending/".length));
    const id = groups[label] ?? "";
    if (!id) return [];
    return [{ contactGroupMembership: { contactGroupResourceName: id } }];
  });
  return { ...body, memberships };
}

export type CleanupWrite = CleanupRequest & {
  action: CleanupAction["action"];
  displayName: string;
  extraResourceNames?: string[];
  deleteResourceName?: string;
};

/** The writes an apply would make. Deletes are only named test contacts and unmatched test markers. */
export function cleanupWrites(report: CleanupReport): CleanupWrite[] {
  return report.actions.flatMap((action) => {
    if (!action.request) return [];
    if (action.action === "delete" && !canDeleteTest({
      displayName: action.displayName,
      givenName: action.before.givenName,
      familyName: action.before.familyName,
      phones: action.phones,
    })) return [];
    return [{ ...action.request, action: action.action, displayName: action.displayName, extraResourceNames: action.extraResourceNames ?? [], deleteResourceName: action.deleteResourceName ?? "" }];
  });
}
