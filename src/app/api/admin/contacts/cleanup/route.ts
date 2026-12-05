import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { staffRole } from "@/lib/auth/session";
import { cleanupMayApply, cleanupWrites, planContactCleanup, type CleanupContact, type CleanupPerson, type CleanupReport, type CleanupWrite } from "@/lib/platform/contacts/cleanup";
import { contactsClientId, contactsClientSecret } from "@/lib/platform/contacts/google-auth";
import { loadContactsRefreshToken } from "@/lib/platform/contacts/connection";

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
  const body = (await request.json().catch(() => null)) as { apply?: unknown; confirm?: unknown; directory?: unknown; people?: unknown } | null;
  const apply = cleanupMayApply({ apply: body?.apply, confirm: body?.confirm });
  const supplied = Array.isArray(body?.directory);
  const people = asPeople(body?.people);
  const loaded = supplied ? { ok: true as const, directory: asContacts(body?.directory) } : await loadGoogleDirectory();
  if (!loaded.ok) return json({ ok: false, dryRun: true, written: false, message: loaded.message }, 503);
  const directory = loaded.directory;
  const report: CleanupReport = planContactCleanup({ directory, people });
  const writes = cleanupWrites(report);
  if (!apply) return json({ ok: true, dryRun: true, written: false, writes: writes.length, report });
  const applied = await applyWrites(writes);
  return json({ ok: applied.failed === 0, dryRun: false, written: applied.written > 0, writes: writes.length, failed: applied.failed, message: applied.reason, report });
}

async function loadGoogleDirectory(): Promise<{ ok: true; directory: CleanupContact[] } | { ok: false; message: string }> {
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
    const response = await fetch("https://people.googleapis.com/v1/people/me/connections?personFields=names,phoneNumbers,emailAddresses,organizations,memberships&pageSize=200&sources=READ_SOURCE_TYPE_CONTACT", {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return { ok: false, message: "Google Contacts could not be read. Nothing was written." };
    const payload = (await response.json()) as { connections?: Record<string, unknown>[] };
    const directory = (payload.connections ?? []).flatMap((person) => {
      const names = Array.isArray(person.names) ? person.names[0] as Record<string, unknown> | undefined : undefined;
      const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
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
      return [{
        resourceName,
        displayName: text(names?.displayName),
        givenName: text(names?.givenName),
        familyName: text(names?.familyName),
        organization: "",
        phones,
        emails,
        labels: [],
      }];
    });
    return { ok: true, directory };
  } catch {
    return { ok: false, message: "Google Contacts could not be read. Nothing was written." };
  }
}

async function applyWrites(writes: CleanupWrite[]): Promise<{ written: number; failed: number; reason: string }> {
  if (writes.length === 0) return { written: 0, failed: 0, reason: "Nothing to write." };
  const refresh = await loadContactsRefreshToken().catch(() => null);
  if (!refresh) return { written: 0, failed: 0, reason: "Google Contacts is not connected. Nothing was written." };
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: contactsClientId(), client_secret: contactsClientSecret(), refresh_token: refresh, grant_type: "refresh_token" }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const tokenJson = (await tokenResponse.json().catch(() => null)) as { access_token?: unknown } | null;
  const token = typeof tokenJson?.access_token === "string" ? tokenJson.access_token : "";
  if (!token) return { written: 0, failed: 0, reason: "Google Contacts could not be opened. Nothing was written." };
  let written = 0;
  let failed = 0;
  for (const write of writes) {
    if (!write.url.startsWith("https://people.googleapis.com/v1/")) {
      failed += 1;
      continue;
    }
    const response = await fetch(write.url, {
      method: write.method,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(write.body ? { "Content-Type": "application/json" } : {}) },
      body: write.body ? JSON.stringify(write.body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) written += 1;
    else failed += 1;
  }
  return { written, failed, reason: failed > 0 ? "Some Google writes were rejected." : "The confirmed cleanup was written." };
}
