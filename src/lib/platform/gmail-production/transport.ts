import {
  INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV,
  productionGmailSendReady,
} from "@/lib/platform/gmail-production/flags";
import { parseGmailSendResponse, parseStrictJsonObject, type GmailResponseDiagnostics } from "@/lib/platform/gmail-production/f24-parse";
import { buildProductionMime, type ProductionMimeMessage } from "@/lib/platform/gmail-production/mime";
import {
  haltProductionGmailAuth,
  refreshProductionGmailAccessToken,
  type ProductionFetch,
} from "@/lib/platform/gmail-production/oauth";

export const GMAIL_SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
export const GMAIL_PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=emailAddress";
export const PRODUCTION_GMAIL_SEND_TIMEOUT_MS = 20_000;
export const PRODUCTION_GMAIL_MAILBOX = "pat.z@orosvc.com";

export type ProductionGmailSendResult =
  | { ok: true; providerMessageId: string; threadId: string; httpStatus: number }
  | { ok: false; timeout: true; error: string }
  | { ok: false; timeout: false; error: string; httpStatus?: number; preAcceptRejected?: boolean; diagnostics?: GmailResponseDiagnostics };

export type PreparedProductionGmailSend = {
  raw: string;
  accessToken: string;
};

function provablePreAccept(status: number): boolean {
  return status === 400 || status === 401 || status === 403 || status === 422;
}

export async function verifyProductionGmailProfile(input: {
  env?: Record<string, string | undefined>;
  fetchImpl?: ProductionFetch;
  accessToken: string;
}): Promise<{ ok: true; emailAddress: string } | { ok: false; reason: string }> {
  const env = input.env ?? process.env;
  const fetchImpl = input.fetchImpl ?? fetch;
  const expected = ((env[INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV] ?? PRODUCTION_GMAIL_MAILBOX).trim() || PRODUCTION_GMAIL_MAILBOX).toLowerCase();
  let response: Response;
  try {
    response = await fetchImpl(GMAIL_PROFILE_URL, {
      method: "GET",
      headers: { authorization: `Bearer ${input.accessToken}` },
      redirect: "error",
      signal: AbortSignal.timeout(PRODUCTION_GMAIL_SEND_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, reason: "gmail_profile_error" };
  }
  if (response.status === 401 || response.status === 403) {
    haltProductionGmailAuth(env);
    return { ok: false, reason: "gmail_profile_unauthorized" };
  }
  const body = await response.text().catch(() => "");
  const parsed = parseStrictJsonObject({
    body,
    httpStatus: response.status,
    contentType: response.headers.get("content-type") ?? "",
    requestedFields: "emailAddress",
  });
  if (!parsed.ok) return { ok: false, reason: "response_invalid" };
  const emailAddress = typeof parsed.value.emailAddress === "string" ? parsed.value.emailAddress.trim().toLowerCase() : "";
  if (!emailAddress || emailAddress !== expected) return { ok: false, reason: "mailbox_identity_mismatch" };
  return { ok: true, emailAddress };
}

export async function prepareProductionGmailSend(input: {
  message: ProductionMimeMessage;
  env?: Record<string, string | undefined>;
  fetchImpl?: ProductionFetch;
}): Promise<{ ok: true; prepared: PreparedProductionGmailSend } | { ok: false; reason: string }> {
  const env = input.env ?? process.env;
  if (!productionGmailSendReady(env)) return { ok: false, reason: "production_gmail_disabled" };
  const mime = buildProductionMime(input.message);
  if (!mime.ok) return mime;
  const fetchImpl = input.fetchImpl ?? fetch;
  const refreshed = await refreshProductionGmailAccessToken({ env, fetchImpl });
  if (!refreshed.ok) return refreshed;
  const profile = await verifyProductionGmailProfile({ env, fetchImpl, accessToken: refreshed.accessToken });
  if (!profile.ok) return profile;
  return { ok: true, prepared: { raw: mime.raw, accessToken: refreshed.accessToken } };
}

export async function postPreparedProductionGmailSend(input: {
  prepared: PreparedProductionGmailSend;
  beforePost: () => Promise<{ ok: true } | { ok: false; reason: string }>;
  env?: Record<string, string | undefined>;
  fetchImpl?: ProductionFetch;
}): Promise<ProductionGmailSendResult> {
  const env = input.env ?? process.env;
  const fetchImpl = input.fetchImpl ?? fetch;
  const gate = await input.beforePost();
  if (!gate.ok) return { ok: false, timeout: false, error: gate.reason, preAcceptRejected: true };
  let response: Response;
  try {
    response = await fetchImpl(GMAIL_SEND_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.prepared.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ raw: input.prepared.raw }),
      redirect: "error",
      signal: AbortSignal.timeout(PRODUCTION_GMAIL_SEND_TIMEOUT_MS),
    });
  } catch (error) {
    const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { ok: false, timeout: true, error: timeout ? "gmail_send_timeout" : "gmail_send_network" };
  }
  if (response.status === 401 || response.status === 403) {
    haltProductionGmailAuth(env);
    return { ok: false, timeout: false, error: "gmail_send_rejected", httpStatus: response.status, preAcceptRejected: true };
  }
  const body = await response.text().catch(() => "");
  const contentType = response.headers.get("content-type") ?? "";
  if (!response.ok) {
    if (provablePreAccept(response.status)) {
      return { ok: false, timeout: false, error: "gmail_send_rejected", httpStatus: response.status, preAcceptRejected: true };
    }
    return { ok: false, timeout: false, error: "gmail_send_ambiguous", httpStatus: response.status };
  }
  const parsed = parseGmailSendResponse({ body, httpStatus: response.status, contentType });
  if (!parsed.ok) {
    return {
      ok: false,
      timeout: false,
      error: "response_invalid",
      httpStatus: response.status,
      diagnostics: parsed.diagnostics,
    };
  }
  return { ok: true, providerMessageId: parsed.id, threadId: parsed.threadId, httpStatus: response.status };
}

export async function sendProductionGmailMessage(input: {
  message: ProductionMimeMessage;
  env?: Record<string, string | undefined>;
  fetchImpl?: ProductionFetch;
  beforePost: () => Promise<{ ok: true } | { ok: false; reason: string }>;
}): Promise<ProductionGmailSendResult> {
  const prepared = await prepareProductionGmailSend(input);
  if (!prepared.ok) return { ok: false, timeout: false, error: prepared.reason, preAcceptRejected: true };
  return postPreparedProductionGmailSend({
    prepared: prepared.prepared,
    beforePost: input.beforePost,
    env: input.env,
    fetchImpl: input.fetchImpl,
  });
}
