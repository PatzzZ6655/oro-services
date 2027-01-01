import "server-only";

import pg from "pg";
import { publicRuntimeCheck } from "@/lib/jobs/public-schema-ready";
import { databaseConnectionString, publicRuntimeDatabaseUrl, publicDbSelection } from "@/lib/jobs/connection";
import { type Query } from "@/lib/jobs/queries";
import { contactsSetupMissing } from "@/lib/platform/contacts/google-auth";
import { countGoogleContacts } from "@/lib/platform/contacts/people-read";
import { readContactsGrant, saveContactsGrant } from "@/lib/platform/contacts/token-store";

export type ContactsConnection = {
  configured: boolean;
  missing: string[];
  connected: boolean;
  count: number | null;
  readError: string;
};

let pool: pg.Pool | null = null;
const ensureSchema = publicRuntimeCheck("contacts");

function requireScopedUrl(): string {
  const url = publicRuntimeDatabaseUrl("contacts");
  if (!url) throw new Error("Public database connection is unavailable.");
  return url;
}

function getPool(): pg.Pool {
  if (!pool) pool = new pg.Pool({ connectionString: databaseConnectionString(requireScopedUrl()), max: 1 });
  return pool;
}

const query: Query = async <T>(text: string, params: unknown[] = []) => {
  const result = await getPool().query(text, params);
  return result.rows as T[];
};

export async function storeContactsGrant(email: string, refreshToken: string): Promise<void> {
  if (!publicRuntimeDatabaseUrl("contacts")) throw new Error("Contacts storage is not available.");
  await ensureSchema(query);
  await saveContactsGrant(query, email, refreshToken);
}

export async function loadContactsConnection(): Promise<ContactsConnection> {
  const missing = contactsSetupMissing();
  if (missing.length > 0) return { configured: false, missing, connected: false, count: null, readError: "" };
  try {
    await ensureSchema(query);
    const grant = await readContactsGrant(query);
    if (!grant) return { configured: true, missing: [], connected: false, count: null, readError: "" };
    try {
      const count = await countGoogleContacts(grant.refreshToken);
      return { configured: true, missing: [], connected: true, count, readError: "" };
    } catch {
      return { configured: true, missing: [], connected: true, count: null, readError: "Google Contacts could not be read." };
    }
  } catch {
    return { configured: true, missing: [], connected: false, count: null, readError: "Contacts storage is not available." };
  }
}

export async function recordContactAudit(input: { actor: string; jobId: string; action: string; contactName: string; address: string; detail: string }): Promise<void> {
  if (!publicRuntimeDatabaseUrl("contacts")) {
    if (publicDbSelection().mode !== "legacy") throw new Error("Contacts storage is not available.");
    return;
  }
  await ensureSchema(query);
  const clip = (value: string, max: number) => value.replace(/[\u0000-\u001F]+/g, " ").trim().slice(0, max);
  await query(
    `INSERT INTO contacts_google_audit (id, actor, job_id, action, contact_name, address, detail) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [crypto.randomUUID(), clip(input.actor, 120), clip(input.jobId, 80), clip(input.action, 40), clip(input.contactName, 120), clip(input.address, 200), clip(input.detail, 200)],
  );
}

export async function loadContactsRefreshToken(): Promise<string | null> {
  if (contactsSetupMissing().length > 0) return null;
  await ensureSchema(query);
  const grant = await readContactsGrant(query);
  return grant?.refreshToken ?? null;
}
