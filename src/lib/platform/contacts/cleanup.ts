import { contactFamilyName, contactOrganization } from "@/lib/platform/contacts/plan";
import { contactLabel, creationSkipReason, type SavePerson } from "@/lib/platform/contacts/creation-save";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { placeholderContactPhone } from "@/lib/platform/automations/flows";

export const cleanupConfirm = "apply-contacts-cleanup";

/** Personal contacts that must never be changed, even if a phone or email matches. */
export const personalExclusions = [
  { displayName: "Jane Gao (干妈)" },
] as const;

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
  phones: string[];
  emails: string[];
  labels: string[];
  /** Existing contact-group resource names, including ones already on the person. */
  groupIds?: string[];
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
};

export type HistoryJob = {
  address: string;
  description?: string;
  createdAt?: string;
  agency?: string;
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
};

export type UnmatchedContact = ContactShape & {
  resourceName: string;
  displayName: string;
  note: "unmatched, left as is";
};

export type CleanupReport = {
  excluded: string[];
  untouched: number;
  unmatched: UnmatchedContact[];
  actions: CleanupAction[];
  skipped: { name: string; reason: string }[];
};

export function cleanupMayApply(input: { apply?: unknown; confirm?: unknown }): boolean {
  return input.apply === 1 && input.confirm === cleanupConfirm;
}

function tidy(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function stripTenantSuffix(name: string): string {
  return tidy(name.replace(/\(\s*tenant\s*\)/gi, " "));
}

function displayOf(person: Pick<CleanupContact, "displayName" | "givenName" | "familyName">): string {
  return tidy(person.displayName || [person.givenName, person.familyName].filter(Boolean).join(" / "));
}

export function isExcludedContact(person: Pick<CleanupContact, "displayName" | "givenName" | "familyName" | "resourceName">): boolean {
  const text = `${person.displayName} ${person.givenName} ${person.familyName} ${person.resourceName}`;
  if (text.includes("干妈")) return true;
  return /jane\s+gao/i.test(text);
}

function phoneKey(phone: string): string {
  const trimmed = phone.trim();
  if (!trimmed || placeholderContactPhone(trimmed)) return "";
  return normalizePhone(trimmed) ?? "";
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

function hasLabel(person: Pick<CleanupContact, "labels" | "groupIds">, label: string, groups: Record<string, string>): boolean {
  if (person.labels.some((item) => item.trim().toLowerCase() === label.toLowerCase())) return true;
  const id = groups[label] ?? "";
  return Boolean(id) && (person.groupIds ?? []).includes(id);
}

export function membershipBody(existingIds: readonly string[], label: string, groups: Record<string, string>): { contactGroupMembership: { contactGroupResourceName: string } }[] {
  const ids = [...existingIds.filter(Boolean)];
  const id = groups[label] ?? "";
  if (id) {
    if (!ids.includes(id)) ids.push(id);
  } else if (!ids.some((item) => item.includes(encodeURIComponent(label)))) {
    ids.push(`contactGroups/pending/${encodeURIComponent(label)}`);
  }
  return ids.map((resourceName) => ({ contactGroupMembership: { contactGroupResourceName: resourceName } }));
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
  return labels.some((item) => item.toLowerCase() === label.toLowerCase()) ? [...labels] : [...labels, label];
}

export type HistoryRecords = {
  jobs: readonly { notionId: string; description: string; address: string; propertyId: string; customerId: string; createdAt: string; contactIds: string[] }[];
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
    return {
      address: job.address || properties.get(job.propertyId) || "",
      description: job.description,
      createdAt: job.createdAt,
      tenants,
      pm: customer ? { name: customer.name, phone: customer.phone, email: customer.email, agency: customer.name } : undefined,
    };
  });
}

/** Turn every past job into tenants, owners, and property managers. No date cutoff and no length cap. */
export function peopleFromHistory(jobs: readonly HistoryJob[]): CleanupPerson[] {
  const people: CleanupPerson[] = [];
  const seen = new Set<string>();
  function add(person: CleanupPerson) {
    const key = phoneKey(person.phone) || emailKey(person.email) || `${person.role}:${stripTenantSuffix(person.name).toLowerCase()}:${person.address.toLowerCase()}`;
    if (!key || seen.has(key)) return;
    seen.add(key);
    people.push({ ...person, name: stripTenantSuffix(person.name) });
  }
  for (const job of jobs) {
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
    tenants: person.role === "pm" ? [] : [{ name: person.name, phone: person.phone, email: person.email, role: person.role }],
    pm: person.role === "pm" ? { name: person.name, phone: person.phone, email: person.email, agency: person.agency } : undefined,
  })));
}

/** Only people matched by phone or email are changed. Personal contacts stay out. Nothing is written here. */
export function planContactCleanup(input: { directory: readonly CleanupContact[]; people: readonly CleanupPerson[]; groups?: Record<string, string> }): CleanupReport {
  const groups = input.groups ?? {};
  const excluded: string[] = [];
  const unmatched: UnmatchedContact[] = [];
  const actions: CleanupAction[] = [];
  const skipped: { name: string; reason: string }[] = [];
  let untouched = 0;
  const buckets = new Map<string, CleanupContact[]>();

  for (const person of input.directory) {
    if (isExcludedContact(person) || personalExclusions.some((item) => displayOf(person) === item.displayName)) {
      excluded.push(displayOf(person) || person.resourceName);
      continue;
    }
    if (isNamedTestContact(person)) {
      const resource = person.resourceName.replace(/^\/+/, "");
      actions.push({
        action: "delete",
        resourceName: person.resourceName,
        displayName: displayOf(person),
        detail: "Named test contact.",
        phones: person.phones,
        before: shape(person),
        after: { givenName: "", familyName: "", labels: [] },
        request: resource ? { method: "DELETE", url: `https://people.googleapis.com/v1/${resource}:deleteContact`, body: null } : null,
      });
      continue;
    }
    const known = matchPeople(person, input.people);
    if (!known) {
      if (isAddressFirst(person)) {
        unmatched.push({ resourceName: person.resourceName, displayName: displayOf(person), ...shape(person), note: "unmatched, left as is" });
      } else untouched += 1;
      continue;
    }
    const key = phoneKey(known.phone) || emailKey(known.email) || person.resourceName;
    const list = buckets.get(key) ?? [];
    list.push(person);
    buckets.set(key, list);
  }

  for (const [key, list] of buckets) {
    const known = input.people.find((item) => phoneKey(item.phone) === key || emailKey(item.email) === key);
    if (!known) continue;
    const keeper = list.find((item) => item.emails.some((email) => emailKey(email))) ?? list[0]!;
    const label = labelFor(known.role);
    const familyName = known.role === "pm" ? (known.agency ?? "").trim() : contactFamilyName(known.address);
    const organization = known.role === "pm" ? "Property Manager" : contactOrganization(known.description ?? "");
    const givenName = stripTenantSuffix(known.name);
    const phones = [...new Set([...keeper.phones, ...list.flatMap((item) => item.phones), known.phone].map((phone) => phoneKey(phone)).filter(Boolean))];
    const emails = [...new Set([...keeper.emails, ...list.flatMap((item) => item.emails), known.email].map((email) => emailKey(email)).filter(Boolean))];
    const memberships = membershipBody(keeper.groupIds ?? [], label, groups);
    const nextLabels = withLabel(keeper.labels, label);
    const patchBody: Record<string, unknown> = {
      names: [{ givenName, familyName }],
      organizations: [{ name: organization }],
      memberships,
      ...(phones.length ? { phoneNumbers: phones.map((value) => ({ value })) } : {}),
      ...(emails.length ? { emailAddresses: emails.map((value) => ({ value })) } : {}),
    };
    const after = { givenName, familyName, labels: nextLabels };
    if (isAddressFirst(keeper) && tidy(keeper.givenName).toLowerCase() !== givenName.toLowerCase()) {
      const resource = keeper.resourceName.replace(/^\/+/, "");
      actions.push({
        action: "reformat",
        resourceName: keeper.resourceName,
        displayName: displayOf(keeper),
        detail: `${givenName} / ${familyName} / ${organization}`,
        phones: keeper.phones,
        before: shape(keeper),
        after,
        request: { method: "PATCH", url: `https://people.googleapis.com/v1/${resource}:updateContact?updatePersonFields=names,organizations,phoneNumbers,emailAddresses,memberships`, body: patchBody },
      });
    }
    if (!hasLabel(keeper, label, groups)) {
      const resource = keeper.resourceName.replace(/^\/+/, "");
      actions.push({
        action: "label",
        resourceName: keeper.resourceName,
        displayName: displayOf(keeper),
        detail: label,
        phones: keeper.phones,
        before: shape(keeper),
        after: { givenName: keeper.givenName, familyName: keeper.familyName, labels: nextLabels },
        request: {
          method: "PATCH",
          url: `https://people.googleapis.com/v1/${resource}:updateContact?updatePersonFields=memberships`,
          body: { memberships },
        },
      });
    }
    for (const extra of list) {
      if (extra.resourceName === keeper.resourceName) continue;
      const resource = keeper.resourceName.replace(/^\/+/, "");
      actions.push({
        action: "merge",
        resourceName: keeper.resourceName,
        displayName: displayOf(extra),
        detail: `Copy fields onto ${keeper.resourceName}. Not deleted.`,
        phones: extra.phones,
        before: shape(extra),
        after,
        request: { method: "PATCH", url: `https://people.googleapis.com/v1/${resource}:updateContact?updatePersonFields=names,organizations,phoneNumbers,emailAddresses,memberships`, body: patchBody },
      });
    }
  }

  for (const person of input.people) {
    if (!person.createdAt || person.createdAt < backfillSince) continue;
    const save: SavePerson = { role: person.role, name: person.name, phone: person.phone, email: person.email };
    const job = { title: person.address, address: person.address, description: person.description ?? "" };
    const reason = creationSkipReason(save, job);
    if (reason) {
      skipped.push({ name: person.name, reason });
      continue;
    }
    const already = input.directory.some((item) => !isExcludedContact(item) && matchPeople(item, [person]));
    if (already) continue;
    const familyName = person.role === "pm" ? (person.agency ?? "") : contactFamilyName(person.address);
    const organization = person.role === "pm" ? "Property Manager" : contactOrganization(person.description ?? "");
    const givenName = stripTenantSuffix(person.name);
    const phone = phoneKey(person.phone);
    const email = emailKey(person.email);
    const label = labelFor(person.role);
    const memberships = membershipBody([], label, groups);
    actions.push({
      action: "backfill",
      resourceName: "",
      displayName: givenName,
      detail: `${person.role} since ${person.createdAt} at ${familyName || person.address}`,
      phones: phone ? [phone] : [],
      before: { givenName: "", familyName: "", labels: [] },
      after: { givenName, familyName, labels: [label] },
      request: {
        method: "POST",
        url: "https://people.googleapis.com/v1/people:createContact",
        body: {
          names: [{ givenName, familyName }],
          organizations: [{ name: organization }],
          memberships,
          ...(phone ? { phoneNumbers: [{ value: phone }] } : {}),
          ...(email ? { emailAddresses: [{ value: email }] } : {}),
        },
      },
    });
  }
  return { excluded, untouched, unmatched, actions, skipped };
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
    const org = Array.isArray(person.organizations) ? person.organizations[0] as { name?: unknown } | undefined : undefined;
    return [{
      resourceName,
      displayName: text(names?.displayName),
      givenName: text(names?.givenName),
      familyName: text(names?.familyName),
      organization: text(org?.name),
      phones,
      emails,
      labels,
      groupIds,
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

export type CleanupWrite = CleanupRequest & { action: CleanupAction["action"]; displayName: string };

/** The writes an apply would make. Deletes are only the three named test contacts. */
export function cleanupWrites(report: CleanupReport): CleanupWrite[] {
  return report.actions.flatMap((action) => {
    if (!action.request) return [];
    if (action.action === "delete" && !isNamedTestContact({
      displayName: action.displayName,
      givenName: action.before.givenName,
      familyName: action.before.familyName,
      phones: action.phones,
    })) return [];
    return [{ ...action.request, action: action.action, displayName: action.displayName }];
  });
}
