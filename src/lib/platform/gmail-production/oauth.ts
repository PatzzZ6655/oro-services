import { createHash } from "node:crypto";
import {
  INVOICE_GMAIL_PRODUCTION_CLIENT_ID_ENV,
  INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET_ENV,
  INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV,
  INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE_ENV,
  INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN_ENV,
  productionGmailCredentialsPresent,
} from "@/lib/platform/gmail-production/flags";

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo";
export const PRODUCTION_GMAIL_TOKEN_TIMEOUT_MS = 10_000;
export const PRODUCTION_GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
export const PRODUCTION_GMAIL_METADATA_SCOPE = "https://www.googleapis.com/auth/gmail.metadata";
export const EXACT_PRODUCTION_GMAIL_SCOPES = [
  PRODUCTION_GMAIL_SEND_SCOPE,
  PRODUCTION_GMAIL_METADATA_SCOPE,
] as const;

const REJECTED_BROAD_SCOPES = [
  "https://mail.google.com/",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.insert",
  "https://www.googleapis.com/auth/gmail.settings.basic",
  "https://www.googleapis.com/auth/gmail.settings.sharing",
  "https://www.googleapis.com/auth/gmail.labels",
] as const;

type CachedToken = { accessToken: string; expiresAtMs: number; fingerprint: string; scopes: string };

const memoryTokens = new Map<string, CachedToken>();

export function clearProductionGmailTokenCache(): void {
  memoryTokens.clear();
}

export type ProductionFetch = typeof fetch;

export function productionCredentialFingerprint(env: Record<string, string | undefined>): string {
  const material = [
    (env[INVOICE_GMAIL_PRODUCTION_CLIENT_ID_ENV] ?? "").trim(),
    (env[INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV] ?? "").trim().toLowerCase(),
    createHash("sha256").update((env[INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN_ENV] ?? "").trim()).digest("hex"),
  ].join("|");
  return createHash("sha256").update(material).digest("hex");
}

function parseScopeSet(returned: string): string[] {
  return returned.split(/\s+/).map((item) => item.trim()).filter(Boolean);
}

export function scopesSatisfied(returned: string, env: Record<string, string | undefined> = {}): boolean {
  void env;
  if (!returned.trim()) return false;
  const granted = parseScopeSet(returned);
  if (granted.some((scope) => (REJECTED_BROAD_SCOPES as readonly string[]).includes(scope))) return false;
  const expected = new Set<string>(EXACT_PRODUCTION_GMAIL_SCOPES);
  if (granted.length !== expected.size) return false;
  return granted.every((scope) => expected.has(scope));
}

function configuredScopeAllowed(env: Record<string, string | undefined>): boolean {
  const configured = (env[INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE_ENV] ?? "").trim();
  if (!configured) return true;
  return configured === PRODUCTION_GMAIL_METADATA_SCOPE || configured === PRODUCTION_GMAIL_SEND_SCOPE;
}

export function haltProductionGmailAuth(env: Record<string, string | undefined> = process.env): void {
  memoryTokens.delete(productionCredentialFingerprint(env));
}

function tokenTimeoutMs(timeoutMs?: number): number {
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs)) return PRODUCTION_GMAIL_TOKEN_TIMEOUT_MS;
  return Math.max(1, Math.min(PRODUCTION_GMAIL_TOKEN_TIMEOUT_MS, Math.floor(timeoutMs)));
}

async function readBodyWithTimeout(response: Response, timeoutMs: number): Promise<string> {
  return Promise.race([
    response.text(),
    new Promise<string>((_, reject) => {
      setTimeout(() => reject(new Error("gmail_timeout")), timeoutMs);
    }),
  ]);
}

async function verifyScopeViaTokeninfo(input: {
  accessToken: string;
  fetchImpl: ProductionFetch;
  timeoutMs?: number;
}): Promise<{ ok: true; scope: string } | { ok: false; reason: string }> {
  const timeoutMs = tokenTimeoutMs(input.timeoutMs);
  let response: Response;
  try {
    const url = new URL(GOOGLE_TOKENINFO_URL);
    url.searchParams.set("access_token", input.accessToken);
    response = await input.fetchImpl(url, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { ok: false, reason: "tokeninfo_failed" };
  }
  let text = "";
  try {
    text = await readBodyWithTimeout(response, timeoutMs);
  } catch {
    return { ok: false, reason: "tokeninfo_failed" };
  }
  if (!response.ok) return { ok: false, reason: "tokeninfo_rejected" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "tokeninfo_invalid" };
  }
  if (!parsed || typeof parsed !== "object") return { ok: false, reason: "tokeninfo_invalid" };
  const scope = typeof (parsed as { scope?: unknown }).scope === "string" ? (parsed as { scope: string }).scope : "";
  if (!scopesSatisfied(scope)) return { ok: false, reason: "token_scope_mismatch" };
  return { ok: true, scope };
}

export async function refreshProductionGmailAccessToken(input: {
  env?: Record<string, string | undefined>;
  fetchImpl?: ProductionFetch;
  now?: Date;
  timeoutMs?: number;
  deadlineMs?: number;
}): Promise<{ ok: true; accessToken: string } | { ok: false; reason: string }> {
  const env = input.env ?? process.env;
  if (!productionGmailCredentialsPresent(env)) {
    return { ok: false, reason: "credentials_absent" };
  }
  if (!configuredScopeAllowed(env)) return { ok: false, reason: "token_scope_mismatch" };
  const now = input.now ?? new Date();
  const fingerprint = productionCredentialFingerprint(env);
  const cached = memoryTokens.get(fingerprint);
  if (cached && cached.expiresAtMs - 30_000 > now.getTime()) {
    if (!scopesSatisfied(cached.scopes, env)) {
      memoryTokens.delete(fingerprint);
      return { ok: false, reason: "token_scope_mismatch" };
    }
    return { ok: true, accessToken: cached.accessToken };
  }
  const remaining = typeof input.deadlineMs === "number" ? input.deadlineMs - Date.now() : undefined;
  if (typeof remaining === "number" && remaining <= 0) return { ok: false, reason: "token_refresh_failed" };
  const timeoutMs = tokenTimeoutMs(remaining ?? input.timeoutMs);
  const fetchImpl = input.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: (env[INVOICE_GMAIL_PRODUCTION_CLIENT_ID_ENV] ?? "").trim(),
    client_secret: (env[INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET_ENV] ?? "").trim(),
    refresh_token: (env[INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN_ENV] ?? "").trim(),
  });
  let response: Response;
  try {
    response = await fetchImpl(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { ok: false, reason: "token_refresh_failed" };
  }
  if (response.status === 401 || response.status === 403) {
    haltProductionGmailAuth(env);
    return { ok: false, reason: "token_refresh_unauthorized" };
  }
  let text = "";
  try {
    const bodyRemaining = typeof input.deadlineMs === "number" ? input.deadlineMs - Date.now() : timeoutMs;
    if (bodyRemaining <= 0) return { ok: false, reason: "token_refresh_failed" };
    text = await readBodyWithTimeout(response, tokenTimeoutMs(bodyRemaining));
  } catch {
    return { ok: false, reason: "token_refresh_failed" };
  }
  if (!response.ok) return { ok: false, reason: "token_refresh_rejected" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "token_response_invalid" };
  }
  if (!parsed || typeof parsed !== "object") return { ok: false, reason: "token_response_invalid" };
  const accessToken = typeof (parsed as { access_token?: unknown }).access_token === "string"
    ? (parsed as { access_token: string }).access_token.trim()
    : "";
  const tokenType = typeof (parsed as { token_type?: unknown }).token_type === "string"
    ? (parsed as { token_type: string }).token_type.trim()
    : "";
  const expiresIn = typeof (parsed as { expires_in?: unknown }).expires_in === "number"
    ? (parsed as { expires_in: number }).expires_in
    : 0;
  let scope = typeof (parsed as { scope?: unknown }).scope === "string"
    ? (parsed as { scope: string }).scope
    : "";
  if (!accessToken || tokenType !== "Bearer" || !(expiresIn > 0)) {
    return { ok: false, reason: "token_response_invalid" };
  }
  if (!scope.trim()) {
    const tokeninfoRemaining = typeof input.deadlineMs === "number" ? input.deadlineMs - Date.now() : timeoutMs;
    if (tokeninfoRemaining <= 0) return { ok: false, reason: "tokeninfo_failed" };
    const tokeninfo = await verifyScopeViaTokeninfo({ accessToken, fetchImpl, timeoutMs: tokeninfoRemaining });
    if (!tokeninfo.ok) return tokeninfo;
    scope = tokeninfo.scope;
  }
  if (!scopesSatisfied(scope, env)) return { ok: false, reason: "token_scope_mismatch" };
  memoryTokens.set(fingerprint, {
    accessToken,
    expiresAtMs: now.getTime() + expiresIn * 1000,
    fingerprint,
    scopes: scope,
  });
  return { ok: true, accessToken };
}
