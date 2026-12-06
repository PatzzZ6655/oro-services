import { bytesToBase64Url, staffRole, tokensMatch } from "@/lib/auth/session";
import { driveFullScope } from "@/lib/platform/drive/quote-pdf";

export const DRIVE_CONNECT_PATH = "/internal/platform/drive-connect";
export const DRIVE_CALLBACK_PATH = "/internal/platform/drive-connect/callback";
export const DRIVE_OAUTH_COOKIE = "oro_drive_oauth";
export const DRIVE_OAUTH_MAX_AGE = 60 * 10;

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const STATE_PREFIX = "oro_drive_oauth.v1.";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function trimmed(name: string, env: object = process.env): string {
  const value = (env as Record<string, unknown>)[name];
  return typeof value === "string" ? value.trim() : "";
}

/** A new OAuth client. The jobs client and the drive.file client are not used. */
export function driveFullClient(env: object = process.env): { clientId: string; clientSecret: string } {
  return { clientId: trimmed("DRIVE_FULL_CLIENT_ID", env), clientSecret: trimmed("DRIVE_FULL_CLIENT_SECRET", env) };
}

export function driveTokenSecret(env: object = process.env): string {
  const secret = trimmed("INTERNAL_SESSION_SECRET", env);
  return secret.length >= 16 ? secret : "";
}

export function driveRedirectUri(origin: string): string {
  return `${origin}${DRIVE_CALLBACK_PATH}`;
}

export function driveConnectAllowed(email: string): boolean {
  return staffRole(email) === "owner";
}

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

async function hmac(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", textEncoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, textEncoder.encode(STATE_PREFIX + payload));
  return bytesToBase64Url(new Uint8Array(signature));
}

export async function sealDriveState(input: { state: string; verifier: string; email: string }, nowMs = Date.now()): Promise<string> {
  const secret = driveTokenSecret();
  if (!secret) throw new Error("Drive consent is not configured.");
  const body = { ...input, v: 1, iat: Math.floor(nowMs / 1000), exp: Math.floor(nowMs / 1000) + DRIVE_OAUTH_MAX_AGE };
  const payload = bytesToBase64Url(textEncoder.encode(JSON.stringify(body)));
  return `${payload}.${await hmac(payload, secret)}`;
}

export async function openDriveState(token: string, nowMs = Date.now()): Promise<{ state: string; verifier: string; email: string } | null> {
  const secret = driveTokenSecret();
  if (!secret || token.length === 0 || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  if (!payload || !signature || !tokensMatch(signature, await hmac(payload, secret))) return null;
  const bytes = base64UrlToBytes(payload);
  if (!bytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(textDecoder.decode(bytes));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const body = parsed as { v?: unknown; iat?: unknown; exp?: unknown; state?: unknown; verifier?: unknown; email?: unknown };
  if (body.v !== 1 || typeof body.iat !== "number" || typeof body.exp !== "number") return null;
  const now = Math.floor(nowMs / 1000);
  if (body.exp <= now || body.iat > now + 60) return null;
  if (typeof body.state !== "string" || typeof body.verifier !== "string" || typeof body.email !== "string") return null;
  return { state: body.state, verifier: body.verifier, email: body.email };
}

async function codeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(verifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

function randomToken(): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** Consent for full Drive, and nothing else. Granted scopes are not carried over. */
export async function driveAuthUrl(input: { origin: string; email: string }): Promise<{ url: string; cookie: string }> {
  const clientId = driveFullClient().clientId;
  if (!clientId || !driveTokenSecret()) throw new Error("Drive consent is not configured.");
  const state = randomToken();
  const verifier = randomToken();
  const url = new URL(AUTH_URL);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", driveRedirectUri(input.origin));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", driveFullScope);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", await codeChallenge(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "false");
  url.searchParams.set("login_hint", input.email);
  return { url: url.toString(), cookie: await sealDriveState({ state, verifier, email: input.email }) };
}

/** Exchanges the code. The refresh token is returned to the caller and is not logged. */
export async function exchangeDriveCode(input: { code: string; verifier: string; redirectUri: string }, fetchImpl: typeof fetch = fetch): Promise<string> {
  const { clientId, clientSecret } = driveFullClient();
  if (!clientId || !clientSecret) throw new Error("Drive consent is not configured.");
  const body = new URLSearchParams({
    code: input.code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: input.redirectUri,
    grant_type: "authorization_code",
    code_verifier: input.verifier,
  });
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 200) throw new Error("Google did not connect.");
  const json = (await response.json()) as { refresh_token?: unknown; scope?: unknown };
  const refreshToken = typeof json.refresh_token === "string" ? json.refresh_token : "";
  const scope = typeof json.scope === "string" ? json.scope.split(/\s+/) : [];
  if (!refreshToken || !scope.includes(driveFullScope)) throw new Error("Google did not connect.");
  return refreshToken;
}
