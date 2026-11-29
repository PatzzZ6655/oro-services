import { NextResponse } from "next/server";
import { verifyGoogleIdToken, type IdentityResult } from "@/lib/auth/google-identity";
import {
  OAUTH_COOKIE_PATH,
  OAUTH_MAX_AGE,
  SESSION_COOKIE,
  authConfigured,
  bytesToBase64Url,
  cookieOptions,
  openToken,
  readSession,
  sealToken,
  tokensMatch,
} from "@/lib/auth/session";
import { CALLBACK_PATH, GOOGLE_AUTH_URL, GOOGLE_TOKEN_URL, publicOrigin } from "@/lib/auth/google";

export const DRIVE_CONSENT_EMAIL = "pat.z@orosvc.com";
export const DRIVE_CONSENT_REDIRECT = `https://www.orosvc.com${CALLBACK_PATH}`;
export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const DOCUMENTS_SCOPE = "https://www.googleapis.com/auth/documents";
/** openid and email are included so the callback can check the Google account. */
export const DRIVE_CONSENT_SCOPE = `${DRIVE_FILE_SCOPE} ${DOCUMENTS_SCOPE} openid email`;
export const DRIVE_CONSENT_COOKIE = "oro_drive_consent";
export const NEXT_REFRESH_ENV = "GOOGLE_DRIVE_REFRESH_TOKEN_NEXT";

const textEncoder = new TextEncoder();
const usedConsentIds = new Map<string, number>();

function consumeConsentId(id: string, now = Date.now()): boolean {
  const cutoff = now - OAUTH_MAX_AGE * 1000;
  for (const [key, seen] of usedConsentIds) {
    if (seen < cutoff) usedConsentIds.delete(key);
  }
  if (usedConsentIds.has(id)) return false;
  usedConsentIds.set(id, now);
  return true;
}

export function driveConsentEnabled(value = process.env.DRIVE_CONSENT_ENABLED): boolean {
  return value === "1";
}

function clientId(): string {
  return process.env.GOOGLE_CLIENT_ID?.trim() ?? "";
}

function clientSecret(): string {
  return process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "";
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(verifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

function cookieValue(request: Request, name: string): string {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq === -1 || trimmed.slice(0, eq) !== name) continue;
    try {
      return decodeURIComponent(trimmed.slice(eq + 1));
    } catch {
      return "";
    }
  }
  return "";
}

function text(message: string, status: number): NextResponse {
  const response = new NextResponse(message, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
    },
  });
  response.cookies.set(DRIVE_CONSENT_COOKIE, "", cookieOptions(0, OAUTH_COOKIE_PATH));
  return response;
}

export function shortScope(scope: string): string {
  if (scope === DRIVE_FILE_SCOPE) return "drive.file";
  if (scope === DOCUMENTS_SCOPE) return "documents";
  const prefix = "https://www.googleapis.com/auth/";
  return scope.startsWith(prefix) ? scope.slice(prefix.length) : scope;
}

export function scopeNames(scope: string): string[] {
  const names = scope.split(/\s+/).filter(Boolean).map(shortScope);
  const first = ["drive.file", "documents"].filter((name) => names.includes(name));
  return [...first, ...names.filter((name) => !first.includes(name))];
}

export function hasDriveConsentScopes(scope: string): boolean {
  const parts = new Set(scope.split(/\s+/).filter(Boolean));
  const file = parts.has(DRIVE_FILE_SCOPE) || parts.has("drive.file");
  const documents = parts.has(DOCUMENTS_SCOPE) || parts.has("documents");
  return file && documents;
}

export async function readDriveConsentState(state: string, nowMs = Date.now()): Promise<{ id: string; verifier: string; nonce: string } | null> {
  if (!driveConsentEnabled() || !state.includes(".")) return null;
  const body = await openToken("drive", state, nowMs);
  if (!body || body.purpose !== "drive-consent") return null;
  const { id, verifier, nonce } = body;
  if (typeof id !== "string" || typeof verifier !== "string" || typeof nonce !== "string") return null;
  if (id.length < 32 || verifier.length < 43 || verifier.length > 128 || nonce.length < 32) return null;
  return { id, verifier, nonce };
}

export function vercelApiCredentials(env: NodeJS.ProcessEnv = process.env): { token: string; projectId: string; teamId: string } | null {
  const token = env.VERCEL_API_TOKEN?.trim() || env.VERCEL_TOKEN?.trim() || "";
  const projectId = env.VERCEL_PROJECT_ID?.trim() ?? "";
  const teamId = env.VERCEL_ORG_ID?.trim() ?? "";
  if (!token || !projectId || !teamId) return null;
  return { token, projectId, teamId };
}

export function driveConsentSetupMessage(env: NodeJS.ProcessEnv = process.env): string {
  if (!env.VERCEL_API_TOKEN?.trim() && !env.VERCEL_TOKEN?.trim()) return "Drive consent isn't ready. Set VERCEL_API_TOKEN first.";
  if (!env.VERCEL_PROJECT_ID?.trim()) return "Drive consent isn't ready. Set VERCEL_PROJECT_ID first.";
  if (!env.VERCEL_ORG_ID?.trim()) return "Drive consent isn't ready. Set VERCEL_ORG_ID first.";
  return "";
}

export async function saveNextRefreshToken(refreshToken: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: true } | { ok: false; message: string }> {
  const creds = vercelApiCredentials();
  if (!creds) return { ok: false, message: "The new token was not saved. Set VERCEL_API_TOKEN first." };
  const query = `teamId=${encodeURIComponent(creds.teamId)}`;
  const headers = { authorization: `Bearer ${creds.token}`, "content-type": "application/json" };
  const created = await fetchImpl(`https://api.vercel.com/v10/projects/${encodeURIComponent(creds.projectId)}/env?${query}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ key: NEXT_REFRESH_ENV, value: refreshToken, type: "sensitive", target: ["production"] }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (created.ok) {
    await created.text().catch(() => "");
    return { ok: true };
  }
  await created.text().catch(() => "");
  const listed = await fetchImpl(`https://api.vercel.com/v9/projects/${encodeURIComponent(creds.projectId)}/env?${query}`, {
    headers: { authorization: `Bearer ${creds.token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!listed.ok) {
    console.error("drive consent env list failed", listed.status);
    return { ok: false, message: "The new token was not saved." };
  }
  const json = (await listed.json()) as { envs?: { id?: string; key?: string }[] };
  const existing = (json.envs ?? []).find((item) => item.key === NEXT_REFRESH_ENV && typeof item.id === "string" && item.id.length > 0);
  if (!existing?.id) {
    console.error("drive consent env create failed", created.status);
    return { ok: false, message: "The new token was not saved." };
  }
  const patched = await fetchImpl(`https://api.vercel.com/v9/projects/${encodeURIComponent(creds.projectId)}/env/${encodeURIComponent(existing.id)}?${query}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ value: refreshToken, type: "sensitive", target: ["production"] }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  await patched.text().catch(() => "");
  if (!patched.ok) {
    console.error("drive consent env update failed", patched.status);
    return { ok: false, message: "The new token was not saved." };
  }
  return { ok: true };
}

export async function beginDriveConsent(request: Request): Promise<Response> {
  if (!driveConsentEnabled()) return text("Not found", 404);
  if (!authConfigured()) return text("Staff sign-in isn't set up yet.", 503);
  const session = await readSession(cookieValue(request, SESSION_COOKIE));
  if (!session) return NextResponse.redirect(new URL("/internal/login", publicOrigin(request)), 302);
  if (session.email !== DRIVE_CONSENT_EMAIL) return text("Not found", 404);
  const setup = driveConsentSetupMessage();
  if (setup) return text(setup, 503);

  const id = randomToken();
  const nonce = randomToken();
  const verifier = randomToken();
  const state = await sealToken("drive", { purpose: "drive-consent", id, nonce, verifier }, OAUTH_MAX_AGE);
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set("client_id", clientId());
  url.searchParams.set("redirect_uri", DRIVE_CONSENT_REDIRECT);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", DRIVE_CONSENT_SCOPE);
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);
  url.searchParams.set("code_challenge", await pkceChallenge(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("login_hint", DRIVE_CONSENT_EMAIL);

  const response = NextResponse.redirect(url, 302);
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.cookies.set(DRIVE_CONSENT_COOKIE, id, cookieOptions(OAUTH_MAX_AGE, OAUTH_COOKIE_PATH));
  return response;
}

type TokenResult = { refreshToken: string; idToken: string; scope: string };

async function exchangeCode(code: string, verifier: string, fetchImpl: typeof fetch): Promise<TokenResult | null> {
  const body = new URLSearchParams({
    code,
    client_id: clientId(),
    client_secret: clientSecret(),
    redirect_uri: DRIVE_CONSENT_REDIRECT,
    grant_type: "authorization_code",
    code_verifier: verifier,
  });
  const response = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 200) {
    console.error("drive consent token exchange failed", response.status);
    return null;
  }
  const json = (await response.json()) as { refresh_token?: unknown; id_token?: unknown; scope?: unknown };
  return {
    refreshToken: typeof json.refresh_token === "string" ? json.refresh_token : "",
    idToken: typeof json.id_token === "string" ? json.id_token : "",
    scope: typeof json.scope === "string" ? json.scope : "",
  };
}

export async function finishDriveConsent(
  request: Request,
  deps: { verify?: typeof verifyGoogleIdToken; fetch?: typeof fetch } = {},
): Promise<Response> {
  const url = new URL(request.url);
  const state = url.searchParams.get("state") ?? "";
  const opened = await readDriveConsentState(state);
  if (!opened) return text("The Drive consent didn't finish. Try again.", 400);
  const cookieId = cookieValue(request, DRIVE_CONSENT_COOKIE);
  if (!cookieId || !tokensMatch(cookieId, opened.id) || !consumeConsentId(opened.id)) return text("The Drive consent didn't finish. Try again.", 400);
  const code = url.searchParams.get("code") ?? "";
  if (code.length < 8 || code.length > 2048 || /[\s\u0000-\u001f]/.test(code)) return text("The Drive consent didn't finish. Try again.", 400);
  const session = await readSession(cookieValue(request, SESSION_COOKIE));
  if (!session || session.email !== DRIVE_CONSENT_EMAIL) return text("The Drive consent didn't finish. Try again.", 400);

  const fetchImpl = deps.fetch ?? fetch;
  const exchanged = await exchangeCode(code, opened.verifier, fetchImpl);
  if (!exchanged) return text("Google did not confirm the consent.", 502);
  if (!exchanged.refreshToken) return text("Google did not return a refresh token. Try again.", 502);
  if (!hasDriveConsentScopes(exchanged.scope)) return text("Google did not grant both Drive scopes.", 502);
  const verify = deps.verify ?? verifyGoogleIdToken;
  const identity: IdentityResult = await verify(exchanged.idToken, { audience: clientId(), nonce: opened.nonce });
  if (!identity.ok || identity.email !== DRIVE_CONSENT_EMAIL) return text("This Google account cannot mint the Drive token.", 403);

  const saved = await saveNextRefreshToken(exchanged.refreshToken, fetchImpl);
  if (!saved.ok) return text(saved.message, 502);
  return text(`OK\n${scopeNames(exchanged.scope).join("\n")}`, 200);
}
