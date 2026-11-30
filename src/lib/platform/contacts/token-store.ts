import { bytesToBase64Url } from "@/lib/auth/session";
import { contactsTokenSecret } from "@/lib/platform/contacts/google-auth";
import type { Query } from "@/lib/jobs/queries";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const grantId = "default";

export const contactsGrantTableSql = `CREATE TABLE IF NOT EXISTS contacts_google_grant (
  id text PRIMARY KEY,
  email text NOT NULL,
  refresh_token text NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now()
)`;

function base64UrlToBytes(value: string): Uint8Array | null {
  if (value.length === 0 || value.length % 4 === 1 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

async function aesKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/** AES-GCM ciphertext. The raw refresh token is not stored and is not put in the return value's error text. */
export async function encryptRefreshToken(token: string, secret = contactsTokenSecret()): Promise<string> {
  if (!secret) throw new Error("Contacts consent is not configured.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret), textEncoder.encode(token)));
  return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(cipher)}`;
}

export async function decryptRefreshToken(stored: string, secret = contactsTokenSecret()): Promise<string> {
  if (!secret) throw new Error("Contacts consent is not configured.");
  const parts = stored.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw new Error("Contacts storage could not be read.");
  const iv = base64UrlToBytes(parts[1] ?? "");
  const cipher = base64UrlToBytes(parts[2] ?? "");
  if (!iv || !cipher) throw new Error("Contacts storage could not be read.");
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource }, await aesKey(secret), cipher as BufferSource);
    return textDecoder.decode(plain);
  } catch {
    throw new Error("Contacts storage could not be read.");
  }
}

export async function saveContactsGrant(query: Query, email: string, refreshToken: string): Promise<void> {
  const stored = await encryptRefreshToken(refreshToken);
  await query(
    `INSERT INTO contacts_google_grant (id, email, refresh_token)
     VALUES ($1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, refresh_token = EXCLUDED.refresh_token, connected_at = now()`,
    [grantId, email, stored],
  );
}

export async function readContactsGrant(query: Query): Promise<{ email: string; refreshToken: string } | null> {
  const rows = await query<{ email: string; refresh_token: string }>(
    `SELECT email, refresh_token FROM contacts_google_grant WHERE id = $1`,
    [grantId],
  );
  const row = rows[0];
  if (!row) return null;
  return { email: row.email, refreshToken: await decryptRefreshToken(row.refresh_token) };
}
