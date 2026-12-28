import { productionGmailSendReady } from "@/lib/platform/gmail-production/flags";
import { parseGmailSendResponse, type GmailResponseDiagnostics } from "@/lib/platform/gmail-production/f24-parse";
import { buildProductionMime, type ProductionMimeMessage } from "@/lib/platform/gmail-production/mime";
import { refreshProductionGmailAccessToken, type ProductionFetch } from "@/lib/platform/gmail-production/oauth";

export const GMAIL_SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
export const PRODUCTION_GMAIL_SEND_TIMEOUT_MS = 20_000;

export type ProductionGmailSendResult =
  | { ok: true; providerMessageId: string; threadId: string; httpStatus: number }
  | { ok: false; timeout: true; error: string }
  | { ok: false; timeout: false; error: string; httpStatus?: number; preAcceptRejected?: boolean; diagnostics?: GmailResponseDiagnostics };

function provablePreAccept(status: number): boolean {
  return status === 400 || status === 401 || status === 403 || status === 422;
}

export async function sendProductionGmailMessage(input: {
  message: ProductionMimeMessage;
  env?: Record<string, string | undefined>;
  fetchImpl?: ProductionFetch;
  accessToken?: string;
}): Promise<ProductionGmailSendResult> {
  const env = input.env ?? process.env;
  if (!productionGmailSendReady(env) && !input.accessToken) {
    return { ok: false, timeout: false, error: "production_gmail_disabled", preAcceptRejected: true };
  }
  const mime = buildProductionMime(input.message);
  if (!mime.ok) return { ok: false, timeout: false, error: mime.reason, preAcceptRejected: true };
  const fetchImpl = input.fetchImpl ?? fetch;
  let accessToken = (input.accessToken ?? "").trim();
  if (!accessToken) {
    const refreshed = await refreshProductionGmailAccessToken({ env, fetchImpl });
    if (!refreshed.ok) return { ok: false, timeout: false, error: refreshed.reason, preAcceptRejected: true };
    accessToken = refreshed.accessToken;
  }
  let response: Response;
  try {
    response = await fetchImpl(GMAIL_SEND_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ raw: mime.raw }),
      redirect: "error",
      signal: AbortSignal.timeout(PRODUCTION_GMAIL_SEND_TIMEOUT_MS),
    });
  } catch (error) {
    const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { ok: false, timeout: true, error: timeout ? "gmail_send_timeout" : "gmail_send_network" };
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

export function productionGmailHttpsTransport(input: {
  env?: Record<string, string | undefined>;
  fetchImpl?: ProductionFetch;
} = {}) {
  return {
    kind: "gmail_api_https" as const,
    send: (message: ProductionMimeMessage) => sendProductionGmailMessage({ ...input, message }),
  };
}
