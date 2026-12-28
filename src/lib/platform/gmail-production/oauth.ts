import {
  INVOICE_GMAIL_PRODUCTION_CLIENT_ID_ENV,
  INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET_ENV,
  INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN_ENV,
  productionGmailCredentialsPresent,
} from "@/lib/platform/gmail-production/flags";

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const PRODUCTION_GMAIL_TOKEN_TIMEOUT_MS = 10_000;

type CachedToken = { accessToken: string; expiresAtMs: number };

let memoryToken: CachedToken | null = null;

export function clearProductionGmailTokenCache(): void {
  memoryToken = null;
}

export type ProductionFetch = typeof fetch;

function redact(value: string): string {
  return value ? "[redacted]" : "";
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
  if (memoryToken && memoryToken.expiresAtMs - 30_000 > now.getTime()) {
    return { ok: true, accessToken: memoryToken.accessToken };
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
  const expiresIn = typeof (parsed as { expires_in?: unknown }).expires_in === "number"
    ? (parsed as { expires_in: number }).expires_in
    : 0;
  if (!accessToken) return { ok: false, reason: "token_response_invalid" };
  memoryToken = {
    accessToken,
    expiresAtMs: now.getTime() + Math.max(60, expiresIn || 300) * 1000,
  };
  void redact(accessToken);
  return { ok: true, accessToken };
}
