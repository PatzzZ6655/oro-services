import { bytesToBase64Url, staffRole, tokensMatch } from "@/lib/auth/session";
import { calendarEventsScope, calendarOAuthClient } from "@/lib/platform/calendar/write";

export const CALENDAR_CONNECT_PATH = "/api/admin/google-calendar/connect";
export const CALENDAR_CALLBACK_PATH = "/api/admin/google-calendar/callback";
export const CALENDAR_OAUTH_PATH = "/api/admin/google-calendar";
export const CALENDAR_OAUTH_COOKIE = "oro_calendar_oauth";
export const CALENDAR_OAUTH_MAX_AGE = 60 * 10;

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const STATE_PREFIX = "oro_calendar_oauth.v1.";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Production redirect. Add this on the Calendar OAuth client, not the jobs client. */
export const calendarRedirectUri = `https://www.orosvc.com${CALENDAR_CALLBACK_PATH}`;

export function calendarConnectAllowed(email: string, raw?: string): boolean {
  return staffRole(email, raw) === "owner";
}

export function calendarRedirect(origin: string): string {
  return `${origin}${CALENDAR_CALLBACK_PATH}`;
}

function sessionSecret(): string {
  const secret = process.env.INTERNAL_SESSION_SECRET?.trim() ?? "";
  return secret.length >= 16 ? secret : "";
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

export async function sealCalendarState(input: { state: string; verifier: string; email: string }, nowMs = Date.now()): Promise<string> {
  const secret = sessionSecret();
  if (!secret) throw new Error("Calendar consent is not configured.");
  const body = { ...input, v: 1, iat: Math.floor(nowMs / 1000), exp: Math.floor(nowMs / 1000) + CALENDAR_OAUTH_MAX_AGE };
  const payload = bytesToBase64Url(textEncoder.encode(JSON.stringify(body)));
  return `${payload}.${await hmac(payload, secret)}`;
}

export async function openCalendarState(token: string, nowMs = Date.now()): Promise<{ state: string; verifier: string; email: string } | null> {
  const secret = sessionSecret();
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
  const body = parsed as { v?: unknown; exp?: unknown; state?: unknown; verifier?: unknown; email?: unknown };
  if (body.v !== 1 || typeof body.exp !== "number" || body.exp <= Math.floor(nowMs / 1000)) return null;
  if (typeof body.state !== "string" || typeof body.verifier !== "string" || typeof body.email !== "string") return null;
  return { state: body.state, verifier: body.verifier, email: body.email };
}

function randomToken(): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function codeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(verifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

/** Consent for calendar events only. Uses the Calendar client when set. */
export async function calendarAuthUrl(origin: string, email: string): Promise<{ url: string; cookie: string }> {
  const clientId = calendarOAuthClient().clientId;
  if (!clientId || !sessionSecret()) throw new Error("Calendar consent is not configured.");
  const state = randomToken();
  const verifier = randomToken();
  const url = new URL(AUTH_URL);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", calendarRedirect(origin));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", calendarEventsScope);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", await codeChallenge(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "false");
  url.searchParams.set("login_hint", email);
  return { url: url.toString(), cookie: await sealCalendarState({ state, verifier, email }) };
}

export async function exchangeCalendarCode(input: { code: string; verifier: string; redirectUri: string }, fetchImpl: typeof fetch = fetch): Promise<string> {
  const { clientId, clientSecret } = calendarOAuthClient();
  if (!clientId || !clientSecret) throw new Error("Calendar consent is not configured.");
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
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    console.info("Calendar consent did not connect.", response.status);
    throw new Error("Google did not connect.");
  }
  const json = (await response.json()) as { refresh_token?: unknown; scope?: unknown };
  const refreshToken = typeof json.refresh_token === "string" ? json.refresh_token : "";
  const scope = typeof json.scope === "string" ? json.scope.split(/\s+/) : [];
  if (!refreshToken || !scope.includes(calendarEventsScope)) throw new Error("Google did not connect.");
  return refreshToken;
}

export function tokenPage(refreshToken: string): string {
  const safe = refreshToken.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Calendar token</title></head><body><p>Copy this into GOOGLE_CALENDAR_REFRESH_TOKEN. It is shown once and is not stored.</p><pre>${safe}</pre><p>Then set CALENDAR_SYNC_ENABLED=1. Leave PLATFORM_AUTOMATION_LIVE unset.</p></body></html>`;
}
