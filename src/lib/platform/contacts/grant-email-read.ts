import "server-only";

import pg from "pg";
import { databaseConnectionString } from "@/lib/jobs/connection";
import { contactsAccountConnected, contactsAccountLine, contactsAccountMissing } from "@/lib/job-action-hints";
import { accountFromStoredEmail, emailFromGoogleAccount } from "@/lib/platform/contacts/grant-email";
import { peopleAccessToken } from "@/lib/platform/contacts/people-read";
import { decryptRefreshToken } from "@/lib/platform/contacts/token-store";

const grantId = "default";
const peopleMe = "https://people.googleapis.com/v1/people/me?personFields=emailAddresses";
const userinfo = "https://www.googleapis.com/oauth2/v3/userinfo";

type Query = <T>(text: string, params?: unknown[]) => Promise<T[]>;

/** The line for the desktop page. The refresh token is never returned. */
export async function loadContactsAccountLine(fetchImpl: typeof fetch = fetch): Promise<string> {
  const email = await readGrantEmail(fetchImpl).catch(() => "");
  if (!email) return contactsAccountMissing;
  if (email === "connected") return contactsAccountConnected;
  return contactsAccountLine(email);
}

async function readGrantEmail(fetchImpl: typeof fetch): Promise<string> {
  const connectionString = process.env.DATABASE_URL?.trim() ?? "";
  if (!connectionString) return "";
  const client = new pg.Client({ connectionString: databaseConnectionString(connectionString) });
  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    const query: Query = async (text, params = []) => {
      if (!/^\s*select\b/i.test(text)) throw new Error("Contacts account lookup is read-only.");
      const result = await client.query(text, params);
      return result.rows;
    };
    const rows = await query<{ email: string | null }>("SELECT email FROM contacts_google_grant WHERE id = $1", [grantId]);
    const stored = accountFromStoredEmail(rows.length === 0 ? null : rows[0]?.email ?? "");
    if (stored === "missing") return "";
    if (stored !== "lookup") return stored;
    return (await emailFromStoredToken(query, fetchImpl)) || "connected";
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.end().catch(() => undefined);
  }
}

async function emailFromStoredToken(query: Query, fetchImpl: typeof fetch): Promise<string> {
  const rows = await query<{ refresh_token: string }>("SELECT refresh_token FROM contacts_google_grant WHERE id = $1", [grantId]);
  const stored = rows[0]?.refresh_token ?? "";
  if (!stored) return "";
  const refresh = await decryptRefreshToken(stored);
  const access = await peopleAccessToken(refresh, fetchImpl);
  for (const url of [peopleMe, userinfo]) {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { authorization: `Bearer ${access}`, accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) continue;
    const email = emailFromGoogleAccount(await response.json().catch(() => null));
    if (email) return email;
  }
  return "";
}
