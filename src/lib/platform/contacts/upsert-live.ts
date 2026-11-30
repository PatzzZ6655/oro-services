import "server-only";

import { contactsClientId, contactsClientSecret } from "@/lib/platform/contacts/google-auth";
import { loadContactsRefreshToken, recordContactAudit } from "@/lib/platform/contacts/connection";
import { contactWriteRequest, contactsAutosaveLive, planContactUpsert, type DirectoryPerson, type UpsertChange } from "@/lib/platform/contacts/upsert";
import type { ContactJobInput } from "@/lib/platform/contacts/plan";

type FetchLike = typeof fetch;

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CONNECTIONS = "https://people.googleapis.com/v1/people/me/connections?personFields=names,phoneNumbers,emailAddresses,organizations,biographies,metadata&pageSize=200&sources=READ_SOURCE_TYPE_CONTACT";

export type UpsertResult = {
  live: boolean;
  written: number;
  changes: UpsertChange[];
  reason: string;
};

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
    const resourceName = textOf(person.resourceName);
    if (!resourceName) continue;
    people.push({
      resourceName,
      etag: textOf(person.etag) || textOf(metadata?.sources?.[0]?.etag),
      givenName: textOf(names?.givenName),
      familyName: textOf(names?.familyName),
      organization: textOf(org?.name),
      phones,
      emails,
      note: textOf(bio?.value),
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

export async function runTenantUpsert(job: ContactJobInput, actor: string, fetchImpl: FetchLike = fetch, now = new Date()): Promise<UpsertResult> {
  const live = contactsAutosaveLive();
  if (!live) {
    const changes = planContactUpsert(job, [], now);
    return { live: false, written: 0, changes, reason: "CONTACTS_AUTOSAVE_LIVE is unset. Nothing was written." };
  }
  const refresh = await loadContactsRefreshToken();
  if (!refresh) return { live: true, written: 0, changes: [], reason: "Google Contacts is not connected." };
  const token = await accessToken(refresh, fetchImpl);
  const directory = await listDirectory(token, fetchImpl);
  const changes = planContactUpsert(job, directory, now);
  let written = 0;
  for (const change of changes) {
    const request = contactWriteRequest(change);
    const response = await fetchImpl(request.url, {
      method: request.method,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(request.body),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    const action = response.ok ? change.kind : "failed";
    if (response.ok) written += 1;
    else console.error("contacts write failed", response.status);
    await recordContactAudit({
      actor,
      jobId: change.jobId,
      action,
      contactName: change.givenName,
      address: change.familyName,
      detail: response.ok ? change.organization : `status ${response.status}`,
    }).catch(() => undefined);
  }
  return { live: true, written, changes, reason: written > 0 ? "Google Contacts was updated." : "Nothing needed writing." };
}
