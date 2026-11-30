import "server-only";

import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { databaseConnectionString } from "@/lib/jobs/connection";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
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
let ready: Promise<void> | null = null;

function getPool(): pg.Pool {
  if (!pool) pool = new pg.Pool({ connectionString: databaseConnectionString(process.env.DATABASE_URL ?? ""), max: 1 });
  return pool;
}

const query: Query = async <T>(text: string, params: unknown[] = []) => {
  const result = await getPool().query(text, params);
  return result.rows as T[];
};

function ensureTable(): Promise<void> {
  if (!ready) {
    const pending = (async () => {
      const sql = readFileSync(join(process.cwd(), "db/migrations/010_contacts_google_grant.sql"), "utf8");
      for (const statement of sqlStatements(sql)) await getPool().query(statement);
    })();
    ready = pending.catch((error: unknown) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}

export async function storeContactsGrant(email: string, refreshToken: string): Promise<void> {
  if (!process.env.DATABASE_URL?.trim()) throw new Error("Contacts storage is not available.");
  await ensureTable();
  await saveContactsGrant(query, email, refreshToken);
}

export async function loadContactsConnection(): Promise<ContactsConnection> {
  const missing = contactsSetupMissing();
  if (missing.length > 0) return { configured: false, missing, connected: false, count: null, readError: "" };
  try {
    await ensureTable();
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

export async function loadContactsRefreshToken(): Promise<string | null> {
  if (contactsSetupMissing().length > 0) return null;
  await ensureTable();
  const grant = await readContactsGrant(query);
  return grant?.refreshToken ?? null;
}
