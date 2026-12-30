import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { staffRole } from "@/lib/auth/session";
import { cleanupMayApply, cleanupWrites, contactsFromPayload, groupNamesFromPayload, groupsByName, mergePeople, planContactCleanup, type CleanupContact, type CleanupPerson, type CleanupReport, type CleanupWrite } from "@/lib/platform/contacts/cleanup";
import { applySlice, runContactWrites } from "@/lib/platform/contacts/apply-run";
import { oroLabelNames, ensureContactGroups } from "@/lib/platform/contacts/group-write";
import { loadHistoryPeople } from "@/lib/platform/contacts/history";
import { contactsClientId, contactsClientSecret } from "@/lib/platform/contacts/google-auth";
import { loadContactsRefreshToken } from "@/lib/platform/contacts/connection";
import { listUserContactGroups } from "@/lib/platform/contacts/people-read";

export const maxDuration = 60;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

async function allowed(request: Request): Promise<boolean> {
  const cron = process.env.CRON_SECRET?.trim() ?? "";
  const header = request.headers.get("authorization") ?? "";
  if (cron.length >= 16 && header === `Bearer ${cron}`) return true;
  const user = await currentUser();
  return Boolean(user && staffRole(user.email) === "owner");
}

function asContacts(value: unknown): CleanupContact[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Partial<CleanupContact>;
    if (typeof row.resourceName !== "string") return [];
    return [{
      resourceName: row.resourceName,
      displayName: typeof row.displayName === "string" ? row.displayName : "",
      givenName: typeof row.givenName === "string" ? row.givenName : "",
      familyName: typeof row.familyName === "string" ? row.familyName : "",
      organization: typeof row.organization === "string" ? row.organization : "",
      phones: Array.isArray(row.phones) ? row.phones.filter((phone) => typeof phone === "string") : [],
      emails: Array.isArray(row.emails) ? row.emails.filter((email) => typeof email === "string") : [],
      labels: Array.isArray(row.labels) ? row.labels.filter((label) => typeof label === "string") : [],
      groupIds: Array.isArray(row.groupIds) ? row.groupIds.filter((id) => typeof id === "string") : [],
      note: typeof row.note === "string" ? row.note : "",
    }];
  });
}

function asPeople(value: unknown): CleanupPerson[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Partial<CleanupPerson>;
    if (row.role !== "tenant" && row.role !== "pm" && row.role !== "owner") return [];
    if (typeof row.name !== "string") return [];
    return [{
      role: row.role,
      name: row.name,
      phone: typeof row.phone === "string" ? row.phone : "",
      email: typeof row.email === "string" ? row.email : "",
      address: typeof row.address === "string" ? row.address : "",
      agency: typeof row.agency === "string" ? row.agency : "",
      description: typeof row.description === "string" ? row.description : "",
      createdAt: typeof row.createdAt === "string" ? row.createdAt : "",
    }];
  });
}

/** Dry-run unless apply is 1 and the confirm text matches. This route does not send mail. */
export async function POST(request: Request): Promise<Response> {
  await connection();
  if (!(await allowed(request))) return json({ ok: false, message: "Not allowed." }, 401);
  const body = (await request.json().catch(() => null)) as { apply?: unknown; confirm?: unknown; directory?: unknown; people?: unknown; history?: unknown; groups?: unknown; limit?: unknown; offset?: unknown; listGroups?: unknown } | null;
  const apply = cleanupMayApply({ apply: body?.apply, confirm: body?.confirm });
  if (body?.listGroups === 1 || body?.listGroups === true) {
    if (apply) return json({ ok: false, dryRun: true, written: false, message: "listGroups only works with apply off. Nothing was written." }, 400);
    return listContactGroups();
  }
  const supplied = Array.isArray(body?.directory);
  let people = asPeople(body?.people);
  let historyNote = "";
  if (body?.history === 1 || body?.history === true) {
    if (neonOnlyOn()) return json({ ok: false, dryRun: true, written: false, message: "Legacy history is retired. Use an explicitly supplied, reviewed people list." }, 410);
    const history = await loadHistoryPeople().catch(() => ({ people: [] as CleanupPerson[], note: "History could not be read. Nothing was written." }));
    people = mergePeople(history.people, people);
    historyNote = history.note;
  }
  const suppliedGroups = asGroups(body?.groups);
  const loaded = supplied ? { ok: true as const, directory: asContacts(body?.directory), groups: suppliedGroups } : await loadGoogleDirectory();
  if (!loaded.ok) return json({ ok: false, dryRun: true, written: false, message: loaded.message }, 503);
  const report: CleanupReport = planContactCleanup({ directory: loaded.directory, people, groups: loaded.groups });
  const writes = cleanupWrites(report);
  const window = applySlice(writes.length, body?.offset, body?.limit);
  if (!apply) return json({ ok: true, dryRun: true, written: false, writes: writes.length, people: people.length, history: historyNote, report });
  const applied = await applyWrites(writes, body?.offset, body?.limit);
  return json({
    ok: applied.failed === 0,
    dryRun: false,
    written: applied.written > 0,
    writes: writes.length,
    attempted: applied.attempted,
    failed: applied.failed,
    remaining: applied.remaining,
    nextOffset: window.remaining > 0 ? 0 : applied.nextOffset,
    message: applied.remaining > 0 ? `${applied.reason} ${applied.remaining} still planned. Call again without offset.` : applied.reason,
    history: historyNote,
    results: applied.results,
    report,
  });
}

function asGroups(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item !== "string" || !item.trim()) continue;
    if (key.startsWith("contactGroups/")) out[item.trim()] = key;
    else out[key] = item.trim();
  }
  return out;
}

async function listContactGroups(): Promise<Response> {
  try {
    const refresh = await loadContactsRefreshToken();
    if (!refresh) return json({ ok: false, dryRun: true, written: false, message: "Google Contacts is not connected. Nothing was written." }, 503);
    const groups = await listUserContactGroups(refresh);
    return json({ ok: true, dryRun: true, written: false, groups });
  } catch {
    return json({ ok: false, dryRun: true, written: false, message: "Google Contacts could not be read. Nothing was written." }, 503);
  }
}

async function loadGoogleDirectory(): Promise<{ ok: true; directory: CleanupContact[]; groups: Record<string, string> } | { ok: false; message: string }> {
  try {
    const refresh = await loadContactsRefreshToken();
    if (!refresh) return { ok: false, message: "Google Contacts is not connected. Nothing was written." };
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ client_id: contactsClientId(), client_secret: contactsClientSecret(), refresh_token: refresh, grant_type: "refresh_token" }),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    const tokenJson = (await tokenResponse.json().catch(() => null)) as { access_token?: unknown } | null;
    const token = typeof tokenJson?.access_token === "string" ? tokenJson.access_token : "";
    if (!token) return { ok: false, message: "Google Contacts could not be read. Nothing was written." };
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    const groupPayloads: { contactGroups?: unknown[] }[] = [];
    let groupPage = "";
    do {
      const url = groupPage
        ? `https://people.googleapis.com/v1/contactGroups?pageSize=200&pageToken=${encodeURIComponent(groupPage)}`
        : "https://people.googleapis.com/v1/contactGroups?pageSize=200";
      const response = await fetch(url, { method: "GET", headers, cache: "no-store", signal: AbortSignal.timeout(20_000) });
      if (!response.ok) break;
      const payload = (await response.json()) as { contactGroups?: unknown[]; nextPageToken?: unknown };
      groupPayloads.push(payload);
      groupPage = typeof payload.nextPageToken === "string" ? payload.nextPageToken : "";
    } while (groupPage);
    const resourceToName = groupNamesFromPayload({ contactGroups: groupPayloads.flatMap((page) => page.contactGroups ?? []) });
    const connections: unknown[] = [];
    let page = "";
    do {
      const url = `https://people.googleapis.com/v1/people/me/connections?personFields=names,phoneNumbers,emailAddresses,organizations,biographies,memberships&pageSize=1000&sources=READ_SOURCE_TYPE_CONTACT${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`;
      const response = await fetch(url, { method: "GET", headers, cache: "no-store", signal: AbortSignal.timeout(20_000) });
      if (!response.ok) return { ok: false, message: "Google Contacts could not be read. Nothing was written." };
      const payload = (await response.json()) as { connections?: unknown[]; nextPageToken?: unknown };
      connections.push(...(payload.connections ?? []));
      page = typeof payload.nextPageToken === "string" ? payload.nextPageToken : "";
    } while (page);
    return { ok: true, directory: contactsFromPayload({ connections }, resourceToName), groups: groupsByName(resourceToName) };
  } catch {
    return { ok: false, message: "Google Contacts could not be read. Nothing was written." };
  }
}

async function applyWrites(writes: CleanupWrite[], offset: unknown, limit: unknown) {
  if (writes.length === 0) return { written: 0, failed: 0, attempted: 0, remaining: 0, nextOffset: 0, results: [], reason: "Nothing to write." };
  const refresh = await loadContactsRefreshToken().catch(() => null);
  if (!refresh) return { written: 0, failed: 0, attempted: 0, remaining: writes.length, nextOffset: 0, results: [], reason: "Google Contacts is not connected. Nothing was written." };
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: contactsClientId(), client_secret: contactsClientSecret(), refresh_token: refresh, grant_type: "refresh_token" }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const tokenJson = (await tokenResponse.json().catch(() => null)) as { access_token?: unknown } | null;
  const token = typeof tokenJson?.access_token === "string" ? tokenJson.access_token : "";
  if (!token) return { written: 0, failed: 0, attempted: 0, remaining: writes.length, nextOffset: 0, results: [], reason: "Google Contacts could not be opened. Nothing was written." };
  const groups = await ensureContactGroups(token, oroLabelNames, fetch).catch(() => ({} as Record<string, string>));
  const applied = await runContactWrites({ writes, offset, limit, groups, token, fetchImpl: fetch });
  const reason = applied.failed > 0 ? "Some Google writes were rejected." : "The confirmed cleanup was written.";
  return { ...applied, reason };
}
