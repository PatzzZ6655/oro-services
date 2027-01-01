import { publicDbSelection } from "@/lib/jobs/connection";
import { bytesToBase64Url, tokensMatch } from "@/lib/auth/session";
import { peopleApiScope } from "@/lib/platform/contacts/plan";

export const CONTACTS_CONNECT_PATH = "/internal/platform/contacts/connect";
export const CONTACTS_CALLBACK_PATH = "/internal/platform/contacts/connect/callback";
export const CONTACTS_OAUTH_COOKIE = "oro_contacts_oauth";
export const CONTACTS_OAUTH_MAX_AGE = 60 * 10;

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const STATE_PREFIX = "oro_contacts_oauth.v1.";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function trimmed(name: string): string {
  const value = process.env[name];
  return typeof value === "string" ? value.trim() : "";
}

export function contactsClientId(): string {
  return trimmed("CONTACTS_GOOGLE_CLIENT_ID");
}

export function contactsClientSecret(): string {
  return trimmed("CONTACTS_GOOGLE_CLIENT_SECRET");
}

export function contactsTokenSecret(): string {
  const secret = trimmed("CONTACTS_TOKEN_SECRET");
  return secret.length >= 16 ? secret : "";
}

/** Names only. Values are never included. */
export function contactsSetupMissing(): string[] {
  const missing: string[] = [];
  if (!contactsClientId()) missing.push("CONTACTS_GOOGLE_CLIENT_ID");
  if (!contactsClientSecret()) missing.push("CONTACTS_GOOGLE_CLIENT_SECRET");
  if (!contactsTokenSecret()) missing.push("CONTACTS_TOKEN_SECRET");
  const db = publicDbSelection();
  if (!db.urls.contacts) missing.push(db.mode === "legacy" ? "DATABASE_URL" : "ORO_CONTACTS_DATABASE_URL");
  return missing;
}

export function contactsRedirectUri(origin: string): string {
  return `${origin}${CONTACTS_CALLBACK_PATH}`;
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

export async function sealContactsState(input: { state: string; verifier: string; email: string }, nowMs = Date.now()): Promise<string> {
  const secret = contactsTokenSecret();
  if (!secret) throw new Error("Contacts consent is not configured.");
  const body = { ...input, v: 1, iat: Math.floor(nowMs / 1000), exp: Math.floor(nowMs / 1000) + CONTACTS_OAUTH_MAX_AGE };
  const payload = bytesToBase64Url(textEncoder.encode(JSON.stringify(body)));
  return `${payload}.${await hmac(payload, secret)}`;
}

export async function openContactsState(token: string, nowMs = Date.now()): Promise<{ state: string; verifier: string; email: string } | null> {
  const secret = contactsTokenSecret();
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
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return bytesToBase64Url(bytes);
}

/** Staff contacts consent. The requested scope is the People API contacts scope and nothing else. */
export async function contactsAuthUrl(input: { origin: string; email: string }): Promise<{ url: string; cookie: string }> {
  const clientId = contactsClientId();
  const secret = contactsTokenSecret();
  if (!clientId || !secret) throw new Error("Contacts consent is not configured.");
  const state = randomToken();
  const verifier = randomToken();
  const url = new URL(AUTH_URL);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", contactsRedirectUri(input.origin));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", peopleApiScope);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", await codeChallenge(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("login_hint", input.email);
  return { url: url.toString(), cookie: await sealContactsState({ state, verifier, email: input.email }) };
}

export type ContactsCodeExchange = { refreshToken: string };

/** Exchanges the code. The refresh token is returned to the caller and is not logged. */
export async function exchangeContactsCode(input: { code: string; verifier: string; redirectUri: string }, fetchImpl: typeof fetch = fetch): Promise<ContactsCodeExchange> {
  const clientId = contactsClientId();
  const clientSecret = contactsClientSecret();
  if (!clientId || !clientSecret) throw new Error("Contacts consent is not configured.");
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
  if (response.status !== 200) {
    console.error("contacts token exchange failed", response.status);
    throw new Error("Google did not connect.");
  }
  const json = (await response.json()) as { refresh_token?: unknown; scope?: unknown };
  const refreshToken = typeof json.refresh_token === "string" ? json.refresh_token : "";
  const scope = typeof json.scope === "string" ? json.scope.split(/\s+/) : [];
  if (!refreshToken || !scope.includes(peopleApiScope)) throw new Error("Google did not connect.");
  return { refreshToken };
}
