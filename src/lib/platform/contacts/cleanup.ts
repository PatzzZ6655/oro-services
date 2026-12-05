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

export const backfillSince = "2026-11-23";

export type CleanupContact = {
  resourceName: string;
  displayName: string;
  givenName: string;
  familyName: string;
  organization: string;
  phones: string[];
  emails: string[];
  labels: string[];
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

export type CleanupAction = {
  action: "reformat" | "merge" | "backfill" | "label" | "delete";
  resourceName: string;
  displayName: string;
  detail: string;
  request: { method: "POST" | "PATCH" | "DELETE"; url: string; body: Record<string, unknown> | null } | null;
};

export type CleanupReport = {
  excluded: string[];
  untouched: number;
  actions: CleanupAction[];
  skipped: { name: string; reason: string }[];
};

export function cleanupMayApply(input: { apply?: unknown; confirm?: unknown }): boolean {
  return input.apply === 1 && input.confirm === cleanupConfirm;
}

function tidy(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function displayOf(person: Pick<CleanupContact, "displayName" | "givenName" | "familyName">): string {
  return tidy(person.displayName || [person.givenName, person.familyName].filter(Boolean).join(" / "));
}

export function isExcludedContact(person: Pick<CleanupContact, "displayName" | "givenName" | "familyName" | "resourceName">): boolean {
  const text = `${person.displayName} ${person.givenName} ${person.familyName} ${person.resourceName}`;
  if (text.includes("干妈")) return true;
  return /jane\s+gao/i.test(text);
}

function isTestDelete(person: CleanupContact): boolean {
  const display = displayOf(person);
  return testContactsToDelete.some((name) => display === name || person.givenName.trim() === name || person.displayName.trim() === name);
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

function personName(value: string): string {
  return value.replace(/\(tenant\)/i, "").replace(/\s+/g, " ").trim();
}

function labelFor(role: CleanupPerson["role"]): string {
  if (role === "pm") return contactLabel.pm;
  if (role === "owner") return contactLabel.owner;
  return contactLabel.tenant;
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

function addressFirst(person: CleanupContact, known: CleanupPerson): boolean {
  const stored = personName(person.familyName);
  if (!stored || stored.toLowerCase() !== known.name.trim().toLowerCase()) return false;
  return person.givenName.trim().toLowerCase() !== known.name.trim().toLowerCase();
}

/** Only people matched by phone or email are in scope. Personal contacts stay out. Nothing is written here. */
export function planContactCleanup(input: { directory: readonly CleanupContact[]; people: readonly CleanupPerson[] }): CleanupReport {
  const excluded: string[] = [];
  const actions: CleanupAction[] = [];
  const skipped: { name: string; reason: string }[] = [];
  let untouched = 0;
  const used = new Set<string>();
  const groups = new Map<string, CleanupContact[]>();

  for (const person of input.directory) {
    if (isExcludedContact(person) || personalExclusions.some((item) => displayOf(person) === item.displayName)) {
      excluded.push(displayOf(person) || person.resourceName);
      continue;
    }
    if (isTestDelete(person)) {
      const resource = person.resourceName.replace(/^\/+/, "");
      actions.push({
        action: "delete",
        resourceName: person.resourceName,
        displayName: displayOf(person),
        detail: "Named test contact.",
        request: resource ? { method: "DELETE", url: `https://people.googleapis.com/v1/${resource}:deleteContact`, body: null } : null,
      });
      used.add(person.resourceName);
      continue;
    }
    const known = matchPeople(person, input.people);
    if (!known) {
      untouched += 1;
      continue;
    }
    const key = phoneKey(known.phone) || emailKey(known.email) || person.resourceName;
    const list = groups.get(key) ?? [];
    list.push(person);
    groups.set(key, list);
  }

  for (const [key, list] of groups) {
    const known = input.people.find((item) => phoneKey(item.phone) === key || emailKey(item.email) === key);
    if (!known) continue;
    const keeper = list.find((item) => item.emails.some((email) => emailKey(email))) ?? list[0]!;
    const familyName = known.role === "pm" ? (known.agency ?? "") : contactFamilyName(known.address);
    const organization = known.role === "pm" ? "Property Manager" : contactOrganization(known.description ?? "");
    const phones = [...new Set([...keeper.phones, ...list.flatMap((item) => item.phones), known.phone].map((phone) => phoneKey(phone) || "").filter(Boolean))];
    const emails = [...new Set([...keeper.emails, ...list.flatMap((item) => item.emails), known.email].map((email) => emailKey(email)).filter(Boolean))];
    const patchBody = {
      names: [{ givenName: known.name.trim(), familyName }],
      organizations: [{ name: organization }],
      ...(phones.length ? { phoneNumbers: phones.map((value) => ({ value })) } : {}),
      ...(emails.length ? { emailAddresses: emails.map((value) => ({ value })) } : {}),
    };
    if (addressFirst(keeper, known)) {
      const resource = keeper.resourceName.replace(/^\/+/, "");
      actions.push({
        action: "reformat",
        resourceName: keeper.resourceName,
        displayName: displayOf(keeper),
        detail: `${known.name} / ${familyName} / ${organization}`,
        request: { method: "PATCH", url: `https://people.googleapis.com/v1/${resource}:updateContact?updatePersonFields=names,organizations,phoneNumbers,emailAddresses`, body: patchBody },
      });
    }
    const label = labelFor(known.role);
    if (!keeper.labels.includes(label)) {
      actions.push({ action: "label", resourceName: keeper.resourceName, displayName: displayOf(keeper), detail: label, request: null });
    }
    for (const extra of list) {
      if (extra.resourceName === keeper.resourceName) continue;
      const resource = keeper.resourceName.replace(/^\/+/, "");
      actions.push({
        action: "merge",
        resourceName: keeper.resourceName,
        displayName: displayOf(extra),
        detail: `Copy fields onto ${keeper.resourceName}. Not deleted.`,
        request: { method: "PATCH", url: `https://people.googleapis.com/v1/${resource}:updateContact?updatePersonFields=names,organizations,phoneNumbers,emailAddresses`, body: patchBody },
      });
    }
    used.add(keeper.resourceName);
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
    const phone = phoneKey(person.phone);
    const email = emailKey(person.email);
    actions.push({
      action: "backfill",
      resourceName: "",
      displayName: person.name,
      detail: `${person.role} since ${person.createdAt} at ${familyName || person.address}`,
      request: {
        method: "POST",
        url: "https://people.googleapis.com/v1/people:createContact",
        body: {
          names: [{ givenName: person.name.trim(), familyName }],
          organizations: [{ name: organization }],
          ...(phone ? { phoneNumbers: [{ value: phone }] } : {}),
          ...(email ? { emailAddresses: [{ value: email }] } : {}),
        },
      },
    });
  }
  void used;
  return { excluded, untouched, actions, skipped };
}

export type CleanupWrite = { method: "POST" | "PATCH" | "DELETE"; url: string; body: Record<string, unknown> | null; action: CleanupAction["action"]; displayName: string };

/** The writes an apply would make. Deletes are only the three named test contacts. */
export function cleanupWrites(report: CleanupReport): CleanupWrite[] {
  return report.actions.flatMap((action) => {
    if (!action.request) return [];
    if (action.action === "delete" && !testContactsToDelete.some((name) => action.displayName === name)) return [];
    return [{ ...action.request, action: action.action, displayName: action.displayName }];
  });
}
