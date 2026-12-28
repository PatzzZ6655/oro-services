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
export const PRODUCTION_GMAIL_TOKEN_TIMEOUT_MS = 10_000;
export const PRODUCTION_GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
export const PRODUCTION_GMAIL_METADATA_SCOPE = "https://www.googleapis.com/auth/gmail.metadata";

type CachedToken = { accessToken: string; expiresAtMs: number; fingerprint: string };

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

function requiredScopes(env: Record<string, string | undefined>): string[] {
  const configured = (env[INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE_ENV] ?? "").trim();
  const scopes = [PRODUCTION_GMAIL_SEND_SCOPE, PRODUCTION_GMAIL_METADATA_SCOPE];
  if (configured && !scopes.includes(configured)) scopes.push(configured);
  return scopes;
}

function scopesSatisfied(returned: string, env: Record<string, string | undefined>): boolean {
  if (!returned.trim()) return true;
  const granted = new Set(returned.split(/\s+/).map((item) => item.trim()).filter(Boolean));
  return requiredScopes(env).every((scope) => granted.has(scope) || granted.has("https://mail.google.com/"));
}

export function haltProductionGmailAuth(env: Record<string, string | undefined> = process.env): void {
  memoryTokens.delete(productionCredentialFingerprint(env));
}

export async function refreshProductionGmailAccessToken(input: {
  env?: Record<string, string | undefined>;
  fetchImpl?: ProductionFetch;
  now?: Date;
}): Promise<{ ok: true; accessToken: string } | { ok: false; reason: string }> {
  const env = input.env ?? process.env;
  if (!productionGmailCredentialsPresent(env)) {
    return { ok: false, reason: "credentials_absent" };
  }
  const now = input.now ?? new Date();
  const fingerprint = productionCredentialFingerprint(env);
  const cached = memoryTokens.get(fingerprint);
  if (cached && cached.expiresAtMs - 30_000 > now.getTime()) {
    return { ok: true, accessToken: cached.accessToken };
  }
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
      signal: AbortSignal.timeout(PRODUCTION_GMAIL_TOKEN_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, reason: "token_refresh_failed" };
  }
  if (response.status === 401 || response.status === 403) {
    haltProductionGmailAuth(env);
    return { ok: false, reason: "token_refresh_unauthorized" };
  }
  const text = await response.text().catch(() => "");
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
  const scope = typeof (parsed as { scope?: unknown }).scope === "string"
    ? (parsed as { scope: string }).scope
    : "";
  if (!accessToken || tokenType !== "Bearer" || !(expiresIn > 0)) {
    return { ok: false, reason: "token_response_invalid" };
  }
  if (!scopesSatisfied(scope, env)) return { ok: false, reason: "token_scope_mismatch" };
  memoryTokens.set(fingerprint, {
    accessToken,
    expiresAtMs: now.getTime() + expiresIn * 1000,
    fingerprint,
  });
  return { ok: true, accessToken };
}
