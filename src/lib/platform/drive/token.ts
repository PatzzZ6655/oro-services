import { bytesToBase64Url } from "@/lib/auth/session";
import { assertShadowBranch } from "@/lib/platform/automations/types";
import { driveFullClient, driveTokenSecret } from "@/lib/platform/drive/consent";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const grantId = "default";
const tokenUrl = "https://oauth2.googleapis.com/token";

const grantSql = `CREATE TABLE IF NOT EXISTS platform.drive_grant (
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

export async function encryptDriveToken(token: string, secret = driveTokenSecret()): Promise<string> {
  if (!secret) throw new Error("Drive consent is not configured.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret), textEncoder.encode(token)));
  return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(cipher)}`;
}

export async function decryptDriveToken(stored: string, secret = driveTokenSecret()): Promise<string> {
  if (!secret) throw new Error("Drive consent is not configured.");
  const parts = stored.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw new Error("Drive storage could not be read.");
  const iv = base64UrlToBytes(parts[1] ?? "");
  const cipher = base64UrlToBytes(parts[2] ?? "");
  if (!iv || !cipher) throw new Error("Drive storage could not be read.");
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource }, await aesKey(secret), cipher as BufferSource);
    return textDecoder.decode(plain);
  } catch {
    throw new Error("Drive storage could not be read.");
  }
}

function envRefresh(env: object = process.env): string {
  const value = (env as { GOOGLE_DRIVE_FULL_REFRESH_TOKEN?: string }).GOOGLE_DRIVE_FULL_REFRESH_TOKEN;
  return typeof value === "string" ? value.trim() : "";
}

/** Saves the refresh token encrypted on the platform test branch. The raw token is not returned. */
export async function saveDriveGrant(email: string, refreshToken: string): Promise<void> {
  const opened = await openBillingQuery();
  if (!opened) throw new Error("The test database is not connected.");
  assertShadowBranch(opened.branch);
  await opened.query(grantSql);
  const stored = await encryptDriveToken(refreshToken);
  await opened.query(
    `INSERT INTO platform.drive_grant (id, email, refresh_token) VALUES ($1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, refresh_token = EXCLUDED.refresh_token, connected_at = now()`,
    [grantId, email, stored],
  );
}

async function storedRefresh(): Promise<string> {
  const opened = await openBillingQuery();
  if (!opened) return "";
  try {
    assertShadowBranch(opened.branch);
    const rows = await opened.query<{ refresh_token: string }>(`SELECT refresh_token FROM platform.drive_grant WHERE id = $1`, [grantId]);
    const stored = rows[0]?.refresh_token ?? "";
    return stored ? await decryptDriveToken(stored) : "";
  } catch {
    return "";
  }
}

/** True when a full-Drive refresh token is available. The token itself is not returned. */
export async function driveIsConnected(env: object = process.env): Promise<boolean> {
  const { clientId, clientSecret } = driveFullClient(env);
  if (!clientId || !clientSecret) return false;
  if (envRefresh(env)) return true;
  return Boolean(await storedRefresh());
}

/** Access token for TEST quote PDF replacement. Null when Drive is not connected. */
export async function driveFullAccessToken(fetchImpl: typeof fetch = fetch, env: object = process.env): Promise<string | null> {
  const { clientId, clientSecret } = driveFullClient(env);
  const refreshToken = envRefresh(env) || (await storedRefresh());
  if (!clientId || !clientSecret || !refreshToken) return null;
  const response = await fetchImpl(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return null;
  const json = (await response.json()) as { access_token?: unknown };
  return typeof json.access_token === "string" && json.access_token ? json.access_token : null;
}
