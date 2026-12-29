import {
  GMAIL_RECONCILE_METADATA_HEADERS,
  type GmailGetRequest,
  type GmailListRequest,
  type GmailMetadataMessage,
  type GmailReconcileClient,
} from "@/lib/platform/outbox/gmail-reconcile";
import {
  INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV,
  invoiceGmailProductionReconcileEnabled,
  productionGmailCredentialsPresent,
} from "@/lib/platform/gmail-production/flags";
import {
  GMAIL_LIST_FIELDS,
  parseGmailGetMetadataResponse,
  parseGmailListResponse,
  parseStrictJsonObject,
  type GmailResponseDiagnostics,
} from "@/lib/platform/gmail-production/f24-parse";
import { refreshProductionGmailAccessToken, type ProductionFetch } from "@/lib/platform/gmail-production/oauth";

export const PRODUCTION_GMAIL_RECONCILE_TIMEOUT_MS = 15_000;
export const PRODUCTION_GMAIL_RECONCILE_BUDGET_MS = 25_000;
export const PRODUCTION_GMAIL_BASELINE_BUDGET_MS = 10_000;
export const GMAIL_GET_METADATA_FIELDS = "id,labelIds,internalDate,payload/headers";

export class ProductionGmailResponseError extends Error {
  readonly reason = "response_invalid";
  readonly diagnostics: GmailResponseDiagnostics;
  constructor(diagnostics: GmailResponseDiagnostics) {
    super("response_invalid");
    this.diagnostics = diagnostics;
  }
}

function listUrl(request: GmailListRequest): string {
  const url = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
  url.searchParams.set("fields", GMAIL_LIST_FIELDS);
  url.searchParams.set("maxResults", String(request.maxResults));
  for (const label of request.labelIds ?? []) url.searchParams.append("labelIds", label);
  if (request.pageToken) url.searchParams.set("pageToken", request.pageToken);
  if (request.q) url.searchParams.set("q", request.q);
  return url.toString();
}

function getUrl(request: GmailGetRequest): string {
  const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(request.id)}`);
  url.searchParams.set("format", "metadata");
  url.searchParams.set("fields", GMAIL_GET_METADATA_FIELDS);
  for (const header of request.metadataHeaders) url.searchParams.append("metadataHeaders", header);
  return url.toString();
}

export function remainingReconcileMs(deadlineMs: number, now = Date.now()): number {
  return deadlineMs - now;
}

function requestBudgetMs(deadlineMs: number): number {
  const remaining = remainingReconcileMs(deadlineMs);
  if (remaining <= 0) throw new Error("gmail_timeout");
  return Math.min(PRODUCTION_GMAIL_RECONCILE_TIMEOUT_MS, remaining);
}

async function withBudget<T>(deadlineMs: number, work: (budgetMs: number) => Promise<T>): Promise<T> {
  const budgetMs = requestBudgetMs(deadlineMs);
  return Promise.race([
    work(budgetMs),
    new Promise<T>((_, reject) => {
      setTimeout(() => reject(new Error("gmail_timeout")), budgetMs);
    }),
  ]);
}

function throwForHttpStatus(status: number, body = ""): void {
  if (status >= 200 && status < 300) return;
  if (status === 429 || /rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i.test(body)) {
    throw new Error(`gmail_rate_limited ${status}`);
  }
  if (status === 401 || status === 403) throw new Error(`gmail_permission_error ${status}`);
  if (status === 404) throw new Error("404 not found");
  throw new Error(`gmail_api_error ${status}`);
}

async function gmailGet(input: {
  url: string;
  accessToken: string;
  fetchImpl: ProductionFetch;
  deadlineMs: number;
}): Promise<{ status: number; contentType: string; body: string }> {
  const response = await withBudget(input.deadlineMs, (budgetMs) => input.fetchImpl(input.url, {
    method: "GET",
    headers: { authorization: `Bearer ${input.accessToken}` },
    redirect: "error",
    signal: AbortSignal.timeout(budgetMs),
  }));
  const bodyBudgetMs = requestBudgetMs(input.deadlineMs);
  const body = await Promise.race([
    response.text(),
    new Promise<string>((_, reject) => {
      setTimeout(() => reject(new Error("gmail_timeout")), bodyBudgetMs);
    }),
  ]);
  throwForHttpStatus(response.status, body);
  return {
    status: response.status,
    contentType: response.headers.get("content-type") ?? "",
    body,
  };
}

export function createProductionGmailReconcileClient(input: {
  env?: Record<string, string | undefined>;
  fetchImpl?: ProductionFetch;
  deadlineMs?: number;
  budgetMs?: number;
}): GmailReconcileClient {
  const env = input.env ?? process.env;
  const fetchImpl = input.fetchImpl ?? fetch;
  const budgetMs = input.budgetMs ?? PRODUCTION_GMAIL_RECONCILE_BUDGET_MS;
  const deadlineMs = input.deadlineMs ?? (Date.now() + budgetMs);
  let cachedToken = "";

  async function token(): Promise<string> {
    if (cachedToken) return cachedToken;
    if (!invoiceGmailProductionReconcileEnabled(env) || !productionGmailCredentialsPresent(env)) {
      throw new Error("production_gmail_reconcile_disabled");
    }
    const remaining = remainingReconcileMs(deadlineMs);
    if (remaining <= 0) throw new Error("gmail_timeout");
    const refreshed = await refreshProductionGmailAccessToken({
      env,
      fetchImpl,
      deadlineMs,
      timeoutMs: remaining,
    });
    if (!refreshed.ok) throw new Error(refreshed.reason);
    cachedToken = refreshed.accessToken;
    return cachedToken;
  }

  return {
    async getProfile() {
      const accessToken = await token();
      const url = "https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=emailAddress";
      const raw = await gmailGet({ url, accessToken, fetchImpl, deadlineMs });
      const parsed = parseStrictJsonObject({
        body: raw.body,
        httpStatus: raw.status,
        contentType: raw.contentType,
        requestedFields: "emailAddress",
      });
      if (!parsed.ok) throw new ProductionGmailResponseError(parsed.diagnostics);
      const emailAddress = typeof parsed.value.emailAddress === "string" ? parsed.value.emailAddress : "";
      const expected = (env[INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV] ?? "").trim().toLowerCase();
      if (expected && emailAddress.trim().toLowerCase() !== expected) {
        return { emailAddress };
      }
      return { emailAddress };
    },
    async listMessages(request: GmailListRequest) {
      const accessToken = await token();
      const raw = await gmailGet({ url: listUrl(request), accessToken, fetchImpl, deadlineMs });
      const parsed = parseGmailListResponse({
        body: raw.body,
        httpStatus: raw.status,
        contentType: raw.contentType,
      });
      if (!parsed.ok) throw new ProductionGmailResponseError(parsed.diagnostics);
      return {
        messages: parsed.messages,
        nextPageToken: parsed.nextPageToken || null,
        resultSizeEstimate: parsed.resultSizeEstimate,
      };
    },
    async getMessage(request: GmailGetRequest): Promise<GmailMetadataMessage> {
      if (request.format !== "metadata") {
        throw new Error("metadata_format_required");
      }
      const allow = new Set(GMAIL_RECONCILE_METADATA_HEADERS.map((name) => name.toLowerCase()));
      if (request.metadataHeaders.length !== GMAIL_RECONCILE_METADATA_HEADERS.length
        || request.metadataHeaders.some((name) => !allow.has(name.toLowerCase()))) {
        throw new Error("metadata_header_allowlist_required");
      }
      const accessToken = await token();
      const raw = await gmailGet({
        url: getUrl({ ...request, format: "metadata", metadataHeaders: GMAIL_RECONCILE_METADATA_HEADERS }),
        accessToken,
        fetchImpl,
        deadlineMs,
      });
      const parsed = parseGmailGetMetadataResponse({
        body: raw.body,
        httpStatus: raw.status,
        contentType: raw.contentType,
      });
      if (!parsed.ok) throw new ProductionGmailResponseError(parsed.diagnostics);
      const value = parsed.value;
      const payload = value.payload && typeof value.payload === "object" ? value.payload as { headers?: unknown } : null;
      const headers = Array.isArray(payload?.headers)
        ? payload!.headers.filter((item): item is { name?: string; value?: string } => Boolean(item) && typeof item === "object")
        : [];
      return {
        id: typeof value.id === "string" ? value.id : "",
        threadId: typeof value.threadId === "string" ? value.threadId : null,
        labelIds: Array.isArray(value.labelIds) ? value.labelIds.filter((item): item is string => typeof item === "string") : [],
        internalDate: typeof value.internalDate === "string" || typeof value.internalDate === "number" ? value.internalDate : null,
        payload: { headers },
      };
    },
  };
}
