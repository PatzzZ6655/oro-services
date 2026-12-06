import "server-only";

import { contactsClientId, contactsClientSecret } from "@/lib/platform/contacts/google-auth";
import { loadContactsRefreshToken, recordContactAudit } from "@/lib/platform/contacts/connection";
import { creationWriteRequest, planCreationContacts, type CreationChange } from "@/lib/platform/contacts/creation-save";
import { ensureContactGroups } from "@/lib/platform/contacts/group-write";
import { contactsAutosaveLive, jobForPlan, type DirectoryPerson, type SaveReport, type UpsertChange } from "@/lib/platform/contacts/upsert";
import type { ContactJobInput } from "@/lib/platform/contacts/plan";

type FetchLike = typeof fetch;

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CONNECTIONS = "https://people.googleapis.com/v1/people/me/connections?personFields=names,phoneNumbers,emailAddresses,organizations,biographies,memberships,metadata&pageSize=200&sources=READ_SOURCE_TYPE_CONTACT";

export type UpsertResult = SaveReport & { changes: UpsertChange[] };

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function directoryFromConnections(payload: { connections?: unknown[] }): DirectoryPerson[] {
  const people: DirectoryPerson[] = [];
  for (const item of payload.connections ?? []) {
    if (!item || typeof item !== "object") continue;
    const person = item as Record<string, unknown>;
    const names = Array.isArray(person.names) ? person.names[0] as Record<string, unknown> | undefined : undefined;
    const org = Array.isArray(person.organizations) ? person.organizations[0] as Record<string, unknown> | undefined : undefined;
    const bio = Array.isArray(person.biographies) ? person.biographies[0] as Record<string, unknown> | undefined : undefined;
    const metadata = person.metadata && typeof person.metadata === "object" ? person.metadata as { sources?: { etag?: unknown }[] } : undefined;
    const phones = Array.isArray(person.phoneNumbers) ? person.phoneNumbers.flatMap((phone) => {
      if (!phone || typeof phone !== "object") return [];
      const row = phone as { canonicalForm?: unknown; value?: unknown };
      return [textOf(row.canonicalForm), textOf(row.value)].filter(Boolean);
    }) : [];
    const emails = Array.isArray(person.emailAddresses) ? person.emailAddresses.flatMap((email) => {
      if (!email || typeof email !== "object") return [];
      return [textOf((email as { value?: unknown }).value)].filter(Boolean);
    }) : [];
    const memberships = Array.isArray(person.memberships) ? person.memberships.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const group = (item as { contactGroupMembership?: { contactGroupResourceName?: unknown } }).contactGroupMembership;
      return [textOf(group?.contactGroupResourceName)].filter(Boolean);
    }) : [];
    const resourceName = textOf(person.resourceName);
    if (!resourceName) continue;
    people.push({
      resourceName,
      etag: textOf(person.etag) || textOf(metadata?.sources?.[0]?.etag),
      givenName: textOf(names?.givenName) || textOf(names?.unstructuredName) || textOf(names?.displayName),
      familyName: textOf(names?.familyName),
      organization: textOf(org?.name),
      phones,
      emails,
      note: textOf(bio?.value),
      memberships,
    });
  }
  return people;
}

async function accessToken(refreshToken: string, fetchImpl: FetchLike): Promise<string> {
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      client_id: contactsClientId(),
      client_secret: contactsClientSecret(),
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 200) {
    console.error("contacts access token failed", response.status);
    throw new Error("Google Contacts could not be read.");
  }
  const json = (await response.json()) as { access_token?: unknown };
  if (typeof json.access_token !== "string" || !json.access_token) throw new Error("Google Contacts could not be read.");
  return json.access_token;
}

async function listDirectory(token: string, fetchImpl: FetchLike): Promise<DirectoryPerson[]> {
  const response = await fetchImpl(CONNECTIONS, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    console.error("contacts list failed", response.status);
    throw new Error("Google Contacts could not be read.");
  }
  return directoryFromConnections((await response.json()) as { connections?: unknown[] });
}

function asUpsert(change: CreationChange): UpsertChange {
  return {
    kind: change.action === "create" ? "create" : "update-format",
    resourceName: change.resourceName,
    etag: change.etag,
    givenName: change.givenName,
    familyName: change.familyName,
    organization: change.organization,
    phone: change.phones[0] ?? "",
    email: change.emails[0] ?? "",
    note: "",
    jobId: change.jobId,
  };
}

export async function runTenantUpsert(job: ContactJobInput, actor: string, fetchImpl: FetchLike = fetch, _now = new Date()): Promise<UpsertResult> {
  void _now;
  const prepared = jobForPlan(job);
  const planned = planCreationContacts(prepared, []);
  if (!contactsAutosaveLive()) {
    return { live: false, created: 0, updated: 0, movedOut: 0, returned: 0, failed: 0, changes: planned.changes.map(asUpsert), reason: "CONTACTS_AUTOSAVE_LIVE is not on. Nothing was written." };
  }
  const refresh = await loadContactsRefreshToken();
  if (!refresh) return { live: true, created: 0, updated: 0, movedOut: 0, returned: 0, failed: 0, changes: [], reason: "Google Contacts is not connected." };
  const token = await accessToken(refresh, fetchImpl);
  const directory = await listDirectory(token, fetchImpl);
  const plannedLive = planCreationContacts(prepared, directory);
  const changes = plannedLive.changes;
  const groups = await ensureContactGroups(token, changes.flatMap((change) => change.addLabels), fetchImpl);
  const counts = { create: 0, update: 0 };
  let failed = 0;
  for (const change of changes) {
    const request = creationWriteRequest(change, groups);
    const response = await fetchImpl(request.url, {
      method: request.method,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(request.body),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) counts[change.action] += 1;
    else {
      failed += 1;
      console.error("contacts write failed", response.status);
    }
    await recordContactAudit({
      actor,
      jobId: change.jobId,
      action: response.ok ? change.action : "failed",
      contactName: change.givenName,
      address: change.familyName,
      detail: response.ok ? change.organization : `status ${response.status}`,
    }).catch(() => undefined);
  }
  const reason = changes.length === 0
    ? "No tenant could be saved. Placeholders were skipped, and this job had no other tenant to write."
    : failed > 0
      ? "Google Contacts rejected a write."
      : "Google Contacts was updated.";
  return { live: true, created: counts.create, updated: counts.update, movedOut: 0, returned: 0, failed, changes: changes.map(asUpsert), reason };
}
