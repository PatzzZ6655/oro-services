import { createHmac, timingSafeEqual } from "node:crypto";
import { EMAIL_OUTBOX_REF_HEADER } from "@/lib/platform/outbox/types";

export const GMAIL_METADATA_SCOPE = "https://www.googleapis.com/auth/gmail.metadata";
export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

export const GMAIL_RECONCILE_METADATA_HEADERS = [
  EMAIL_OUTBOX_REF_HEADER,
  "Message-ID",
  "From",
  "To",
  "Subject",
] as const;

export const gmailReconcileQueryModes = ["gmail_metadata_bounded", "gmail_readonly_query"] as const;
export type GmailReconcileQueryMode = (typeof gmailReconcileQueryModes)[number];

export const INVOICE_A9B_GMAIL_UNKNOWN_RECONCILE_FLAG = "INVOICE_A9B_GMAIL_UNKNOWN_RECONCILE_ENABLED";
export const INVOICE_A9B_GMAIL_HEADER_PROBE_FLAG = "INVOICE_A9B_GMAIL_HEADER_PROBE_PASSED";
export const INVOICE_A9B_GMAIL_RECONCILE_MODE_ENV = "INVOICE_A9B_GMAIL_RECONCILE_MODE";
export const INVOICE_A9B_GMAIL_OAUTH_SCOPE_ENV = "INVOICE_A9B_GMAIL_OAUTH_SCOPE";
export const INVOICE_A9B_GMAIL_MAILBOX_ENV = "INVOICE_A9B_GMAIL_MAILBOX";

export const GMAIL_RECONCILE_PAGE_SIZE = 500;
export const GMAIL_RECONCILE_PAGE_SAFETY_CAP = 20;
export const GMAIL_RECONCILE_GET_CONCURRENCY = 8;
export const GMAIL_RECONCILE_WINDOW_MS = 15 * 60 * 1000;

export type GmailHeader = { name?: string | null; value?: string | null };

export type GmailMetadataMessage = {
  id?: string | null;
  threadId?: string | null;
  labelIds?: readonly string[] | null;
  internalDate?: string | number | null;
  payload?: { headers?: readonly GmailHeader[] | null } | null;
};

export type GmailListRequest = {
  userId: "me";
  labelIds?: readonly string[];
  q?: string;
  pageToken?: string;
  maxResults: number;
};

export type GmailGetRequest = {
  userId: "me";
  id: string;
  format: "metadata";
  metadataHeaders: readonly string[];
};

export type GmailReconcileClient = {
  getProfile(): Promise<{ emailAddress?: string | null }>;
  listMessages(request: GmailListRequest): Promise<{
    messages?: readonly { id?: string | null }[] | null;
    nextPageToken?: string | null;
  }>;
  getMessage(request: GmailGetRequest): Promise<GmailMetadataMessage>;
};

export type GmailReconcileTarget = {
  reconciliationRef: string;
  from: string;
  to: string;
  subject: string;
  claimedAt: string;
  mailbox: string;
};

export type GmailReconcileSuccess = {
  ok: true;
  providerMessageId: string;
  deliveredRfcMessageId: string;
  mode: GmailReconcileQueryMode;
};

export type GmailReconcileFailure = {
  ok: false;
  reason: "manual_reconcile_required";
  detail: string;
  continuation?: string;
};

export type GmailReconcileResult = GmailReconcileSuccess | GmailReconcileFailure;

function fail(detail: string): GmailReconcileFailure {
  return { ok: false, reason: "manual_reconcile_required", detail };
}

export function invoiceA9BGmailUnknownReconcileEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[INVOICE_A9B_GMAIL_UNKNOWN_RECONCILE_FLAG] === "true"
    && env[INVOICE_A9B_GMAIL_HEADER_PROBE_FLAG] === "true";
}

export function configuredGmailReconcileMode(
  env: Record<string, string | undefined> = process.env,
): GmailReconcileQueryMode | null {
  const mode = (env[INVOICE_A9B_GMAIL_RECONCILE_MODE_ENV] ?? "").trim();
  if (mode === "gmail_metadata_bounded" || mode === "gmail_readonly_query") return mode;
  return null;
}

export function configuredGmailOauthScope(env: Record<string, string | undefined> = process.env): string {
  return (env[INVOICE_A9B_GMAIL_OAUTH_SCOPE_ENV] ?? "").trim();
}

export function configuredGmailMailbox(env: Record<string, string | undefined> = process.env): string {
  return (env[INVOICE_A9B_GMAIL_MAILBOX_ENV] ?? "").trim().toLowerCase();
}

export function gmailMetadataScopeSupportsQuery(): false {
  return false;
}

/**
 * Build a fail-closed Gmail users.messages.list request.
 * gmail.metadata never receives `q`. readonly query mode requires an explicit
 * gmail.readonly scope and UNIX-second time bounds.
 */
export function buildGmailSentListRequest(input: {
  mode: GmailReconcileQueryMode;
  scope: string;
  claimedAt: string;
  pageToken?: string;
  now?: Date;
}): { ok: true; request: GmailListRequest } | GmailReconcileFailure {
  const claimedMs = Date.parse(input.claimedAt);
  if (!Number.isFinite(claimedMs)) return fail("claimed_at_required");
  if (input.mode === "gmail_metadata_bounded") {
    if (input.scope !== GMAIL_METADATA_SCOPE && input.scope !== GMAIL_READONLY_SCOPE) {
      return fail("unsupported_gmail_scope");
    }
    const request: GmailListRequest = {
      userId: "me",
      labelIds: ["SENT"],
      maxResults: GMAIL_RECONCILE_PAGE_SIZE,
      ...(input.pageToken ? { pageToken: input.pageToken } : {}),
    };
    if ("q" in request) return fail("metadata_scope_query_forbidden");
    return { ok: true, request };
  }
  if (input.mode === "gmail_readonly_query") {
    if (input.scope !== GMAIL_READONLY_SCOPE) return fail("gmail_readonly_required_for_query");
    const after = Math.floor((claimedMs - GMAIL_RECONCILE_WINDOW_MS) / 1000);
    const before = Math.ceil((claimedMs + GMAIL_RECONCILE_WINDOW_MS) / 1000);
    return {
      ok: true,
      request: {
        userId: "me",
        labelIds: ["SENT"],
        q: `in:sent after:${after} before:${before}`,
        maxResults: GMAIL_RECONCILE_PAGE_SIZE,
        ...(input.pageToken ? { pageToken: input.pageToken } : {}),
      },
    };
  }
  return fail("reconcile_mode_required");
}

export function gmailGetMetadataRequest(id: string): GmailGetRequest {
  return {
    userId: "me",
    id,
    format: "metadata",
    metadataHeaders: GMAIL_RECONCILE_METADATA_HEADERS,
  };
}

function headerValues(headers: readonly GmailHeader[] | null | undefined, name: string): string[] {
  const wanted = name.trim().toLowerCase();
  return (headers ?? [])
    .filter((header) => (header.name ?? "").trim().toLowerCase() === wanted)
    .map((header) => (header.value ?? "").trim());
}

function parseSingleAddress(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/[,;]/.test(trimmed)) return null;
  const angles = [...trimmed.matchAll(/<([^>]*)>/g)];
  if (angles.length > 1) return null;
  if (angles.length === 1) {
    const complete = trimmed.match(/^(.*)<([^>]+)>\s*$/);
    if (!complete) return null;
    const email = (complete[2] ?? "").trim().toLowerCase();
    if (!email || !email.includes("@") || /\s/.test(email) || /[,;<>]/.test(email)) return null;
    return email;
  }
  if (/\s/.test(trimmed) || !trimmed.includes("@") || /[<>]/.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

function parseInternalDateMs(value: string | number | null | undefined): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function inClaimWindow(internalDate: string | number | null | undefined, claimedAt: string): boolean {
  const claimedMs = Date.parse(claimedAt);
  const messageMs = parseInternalDateMs(internalDate);
  if (!Number.isFinite(claimedMs) || messageMs == null) return false;
  return Math.abs(messageMs - claimedMs) <= GMAIL_RECONCILE_WINDOW_MS;
}

type ParsedCandidate = {
  id: string;
  from: string;
  to: string;
  subject: string;
  reconciliationRef: string;
  rfcMessageId: string;
  labels: readonly string[];
};

function parseCandidate(message: GmailMetadataMessage): { ok: true; candidate: ParsedCandidate } | GmailReconcileFailure {
  const id = (message.id ?? "").trim();
  if (!id) return fail("gmail_message_id_missing");
  if (!message.payload || !Array.isArray(message.payload.headers)) return fail("gmail_metadata_missing");
  const headers = message.payload.headers;
  const refs = headerValues(headers, EMAIL_OUTBOX_REF_HEADER);
  if (refs.length > 1) return fail("duplicate_correlation_header");
  if (refs.length === 1 && !refs[0]) return fail("malformed_correlation_header");
  const from = headerValues(headers, "From");
  const to = headerValues(headers, "To");
  const subject = headerValues(headers, "Subject");
  const rfc = headerValues(headers, "Message-ID");
  if (refs.length === 1) {
    if (from.length !== 1 || !parseSingleAddress(from[0] ?? "")) return fail("from_header_invalid");
    if (to.length !== 1 || !parseSingleAddress(to[0] ?? "")) return fail("to_header_invalid");
    if (subject.length !== 1 || !subject[0]) return fail("subject_header_invalid");
  }
  return {
    ok: true,
    candidate: {
      id,
      from: from[0] ?? "",
      to: to[0] ?? "",
      subject: subject[0] ?? "",
      reconciliationRef: refs[0] ?? "",
      rfcMessageId: rfc.length === 1 ? rfc[0]! : "",
      labels: message.labelIds ?? [],
    },
  };
}

function candidateMatches(candidate: ParsedCandidate, target: GmailReconcileTarget): boolean {
  if (!candidate.reconciliationRef || candidate.reconciliationRef !== target.reconciliationRef.trim()) return false;
  const from = parseSingleAddress(candidate.from);
  const to = parseSingleAddress(candidate.to);
  const expectedFrom = parseSingleAddress(target.from);
  const expectedTo = parseSingleAddress(target.to);
  if (!from || !to || !expectedFrom || !expectedTo) return false;
  if (from !== expectedFrom || to !== expectedTo) return false;
  if (candidate.subject !== target.subject) return false;
  if (!candidate.labels.includes("SENT")) return false;
  return true;
}

function redactReason(value: string): string {
  return value
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/access_token=[^&\s]+/gi, "access_token=[redacted]")
    .replace(/refresh_token=[^&\s]+/gi, "refresh_token=[redacted]")
    .slice(0, 80);
}

function logReconcile(stage: string, started: number, result: { ok: boolean; reason?: string }) {
  const payload = {
    scope: "gmail_reconcile",
    stage,
    durationMs: Date.now() - started,
    ok: result.ok,
    reason: redactReason(result.reason ?? ""),
  };
  if (result.ok) console.info(JSON.stringify(payload));
  else console.error(JSON.stringify(payload));
}

function budgetExceeded(deadlineMs?: number): boolean {
  return typeof deadlineMs === "number" && Date.now() >= deadlineMs;
}

type ScanProgress = {
  listedIds: string[];
  fetchedIds: string[];
  parsed: ParsedCandidate[];
  storedId: string;
  reconciliationRef: string;
};

function signContinuation(secret: string, progress: ScanProgress): string {
  const body = Buffer.from(JSON.stringify(progress), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

function readContinuation(secret: string, token: string): ScanProgress | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", secret).update(body).digest();
  const actual = Buffer.from(sig, "base64url");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as ScanProgress;
  } catch {
    return null;
  }
}

function incomplete(progress: ScanProgress, secret?: string): GmailReconcileFailure {
  const failure = fail("reconcile_incomplete");
  if (secret) failure.continuation = signContinuation(secret, progress);
  return failure;
}

async function mapPool<T, R>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function run(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index]!);
    }
  }
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length || 1)) }, () => run());
  await Promise.all(workers);
  return results;
}

async function listAllSentIds(input: {
  client: GmailReconcileClient;
  mode: GmailReconcileQueryMode;
  scope: string;
  claimedAt: string;
  deadlineMs?: number;
}): Promise<{ ok: true; ids: string[] } | GmailReconcileFailure> {
  const ids: string[] = [];
  const seen = new Set<string>();
  let pageToken: string | undefined;
  let pages = 0;
  while (pages < GMAIL_RECONCILE_PAGE_SAFETY_CAP) {
    if (budgetExceeded(input.deadlineMs)) return fail("reconcile_budget_exceeded");
    const built = buildGmailSentListRequest({
      mode: input.mode,
      scope: input.scope,
      claimedAt: input.claimedAt,
      pageToken,
    });
    if (!built.ok) return built;
    if (input.mode === "gmail_metadata_bounded" && built.request.q) {
      return fail("metadata_scope_query_forbidden");
    }
    const listed = await input.client.listMessages(built.request);
    pages += 1;
    for (const item of listed.messages ?? []) {
      const id = (item.id ?? "").trim();
      if (!id) return fail("gmail_message_id_missing");
      if (seen.has(id)) return fail("duplicate_gmail_resource_id");
      seen.add(id);
      ids.push(id);
    }
    const next = (listed.nextPageToken ?? "").trim();
    if (!next) return { ok: true, ids };
    pageToken = next;
  }
  return fail("pagination_truncated");
}

export async function reconcileGmailSentByOutboxRef(input: {
  client: GmailReconcileClient;
  target: GmailReconcileTarget;
  mode: GmailReconcileQueryMode;
  scope: string;
  storedProviderMessageId?: string;
  deadlineMs?: number;
  pinnedDuplicateProof?: boolean;
  continuation?: string;
  continuationSecret?: string;
}): Promise<GmailReconcileResult> {
  const storedRef = input.target.reconciliationRef.trim();
  if (!storedRef) return fail("reconciliation_ref_required");
  if (!input.target.from.trim() || !input.target.to.trim() || !input.target.subject.trim()) {
    return fail("envelope_required");
  }

  const overallStarted = Date.now();
  let profileEmail = "";
  const profileStarted = Date.now();
  try {
    if (budgetExceeded(input.deadlineMs)) {
      logReconcile("profile", profileStarted, { ok: false, reason: "reconcile_budget_exceeded" });
      return fail("reconcile_budget_exceeded");
    }
    const profile = await input.client.getProfile();
    profileEmail = (profile.emailAddress ?? "").trim().toLowerCase();
  } catch (error) {
    const text = error instanceof Error ? error.message : "gmail_profile_error";
    logReconcile("profile", profileStarted, { ok: false, reason: text });
    if (/abort|timeout/i.test(text)) return fail("gmail_timeout");
    if (/permission|403|401|unauthorized/i.test(text)) return fail("gmail_permission_error");
    return fail("gmail_profile_error");
  }
  if (!profileEmail || profileEmail !== input.target.mailbox.trim().toLowerCase()) {
    logReconcile("profile", profileStarted, { ok: false, reason: "mailbox_identity_mismatch" });
    return fail("mailbox_identity_mismatch");
  }
  logReconcile("profile", profileStarted, { ok: true });

  const storedId = (input.storedProviderMessageId ?? "").trim();
  let storedCandidate: ParsedCandidate | null = null;
  if (storedId) {
    const started = Date.now();
    try {
      if (budgetExceeded(input.deadlineMs)) {
        logReconcile("direct_get", started, { ok: false, reason: "reconcile_budget_exceeded" });
        return fail("reconcile_budget_exceeded");
      }
      const message = await input.client.getMessage(gmailGetMetadataRequest(storedId));
      if ((message.id ?? "").trim() !== storedId) {
        logReconcile("direct_get", started, { ok: false, reason: "provider_message_id_mismatch" });
        return fail("provider_message_id_mismatch");
      }
      if (parseInternalDateMs(message.internalDate) == null) {
        logReconcile("direct_get", started, { ok: false, reason: "internal_date_missing" });
        return fail("internal_date_missing");
      }
      if (!inClaimWindow(message.internalDate, input.target.claimedAt)) {
        logReconcile("direct_get", started, { ok: false, reason: "internal_date_outside_window" });
        return fail("internal_date_outside_window");
      }
      const candidate = parseCandidate(message);
      if (!candidate.ok) {
        logReconcile("direct_get", started, { ok: false, reason: candidate.detail });
        return candidate;
      }
      if (!candidate.candidate.reconciliationRef) {
        logReconcile("direct_get", started, { ok: false, reason: "correlation_ref_missing" });
        return fail("correlation_ref_missing");
      }
      if (!candidateMatches(candidate.candidate, input.target)) {
        logReconcile("direct_get", started, { ok: false, reason: "direct_message_mismatch" });
        return fail("direct_message_mismatch");
      }
      if (!/^<[^<>\s]+@[^<>\s]+>$/.test(candidate.candidate.rfcMessageId.trim())) {
        logReconcile("direct_get", started, { ok: false, reason: "rfc_message_id_required" });
        return fail("rfc_message_id_required");
      }
      storedCandidate = candidate.candidate;
      logReconcile("direct_get", started, { ok: true });
    } catch (error) {
      const text = error instanceof Error ? error.message : "gmail_api_error";
      logReconcile("direct_get", started, { ok: false, reason: text });
      if (/permission|403|401|unauthorized/i.test(text)) return fail("gmail_permission_error");
      if (/404|not found/i.test(text)) return fail("gmail_message_missing");
      if (/abort|timeout/i.test(text)) return fail("gmail_timeout");
      return fail("gmail_api_error");
    }
  }

  if (input.pinnedDuplicateProof) {
    if (!storedId || !storedCandidate) {
      logReconcile("result", overallStarted, { ok: false, reason: "pinned_evidence_requires_direct_get" });
      return fail("pinned_evidence_requires_direct_get");
    }
    logReconcile("pinned_duplicate_proof", overallStarted, { ok: true });
    logReconcile("result", overallStarted, { ok: true });
    return {
      ok: true,
      providerMessageId: storedId,
      deliveredRfcMessageId: storedCandidate.rfcMessageId.trim(),
      mode: input.mode,
    };
  }

  const parsed: ParsedCandidate[] = [];
  const scanStarted = Date.now();
  const resumed = input.continuation && input.continuationSecret
    ? readContinuation(input.continuationSecret, input.continuation)
    : null;
  if (input.continuation && !resumed) return fail("continuation_invalid");
  if (resumed && (resumed.storedId !== storedId || resumed.reconciliationRef !== storedRef)) {
    return fail("continuation_mismatch");
  }

  try {
    let listedIds = resumed?.listedIds ?? [];
    const fetchedIds = new Set(resumed?.fetchedIds ?? []);
    if (resumed?.parsed) parsed.push(...resumed.parsed);
    if (listedIds.length === 0) {
      const listed = await listAllSentIds({
        client: input.client,
        mode: input.mode,
        scope: input.scope,
        claimedAt: input.target.claimedAt,
        deadlineMs: input.deadlineMs,
      });
      if (!listed.ok) {
        logReconcile("bounded_scan", scanStarted, { ok: false, reason: listed.detail });
        if (listed.detail === "reconcile_budget_exceeded") {
          return incomplete({ listedIds: [], fetchedIds: [], parsed: [], storedId, reconciliationRef: storedRef }, input.continuationSecret);
        }
        return listed;
      }
      listedIds = listed.ids;
    }
    if (storedCandidate && listedIds.includes(storedId) && !parsed.some((candidate) => candidate.id === storedId)) {
      parsed.push(storedCandidate);
      fetchedIds.add(storedId);
    }
    const pending = listedIds.filter((id) => !fetchedIds.has(id) && !(storedCandidate && id === storedId));
    for (let offset = 0; offset < pending.length; offset += GMAIL_RECONCILE_GET_CONCURRENCY) {
      if (budgetExceeded(input.deadlineMs)) {
        return incomplete({
          listedIds,
          fetchedIds: [...fetchedIds],
          parsed,
          storedId,
          reconciliationRef: storedRef,
        }, input.continuationSecret);
      }
      const batch = pending.slice(offset, offset + GMAIL_RECONCILE_GET_CONCURRENCY);
      const fetched = await mapPool(batch, GMAIL_RECONCILE_GET_CONCURRENCY, async (id) => {
        const message = await input.client.getMessage(gmailGetMetadataRequest(id));
        if ((message.id ?? "").trim() !== id) throw new Error("gmail_message_id_mismatch");
        if (parseInternalDateMs(message.internalDate) == null) throw new Error("internal_date_missing");
        const candidate = parseCandidate(message);
        if (!candidate.ok) throw new Error(candidate.detail);
        return { id, message, candidate: candidate.candidate };
      });
      for (const item of fetched) {
        fetchedIds.add(item.id);
        if (item.candidate.reconciliationRef === storedRef && !inClaimWindow(item.message.internalDate, input.target.claimedAt)) {
          logReconcile("bounded_scan", scanStarted, { ok: false, reason: "internal_date_outside_window" });
          return fail("internal_date_outside_window");
        }
        if (!inClaimWindow(item.message.internalDate, input.target.claimedAt)) continue;
        parsed.push(item.candidate);
      }
    }
    if (budgetExceeded(input.deadlineMs)) {
      return incomplete({
        listedIds,
        fetchedIds: [...fetchedIds],
        parsed,
        storedId,
        reconciliationRef: storedRef,
      }, input.continuationSecret);
    }
    const recheck = await listAllSentIds({
      client: input.client,
      mode: input.mode,
      scope: input.scope,
      claimedAt: input.target.claimedAt,
      deadlineMs: input.deadlineMs,
    });
    if (!recheck.ok) {
      logReconcile("bounded_scan", scanStarted, { ok: false, reason: recheck.detail });
      if (recheck.detail === "reconcile_budget_exceeded") {
        return incomplete({
          listedIds,
          fetchedIds: [...fetchedIds],
          parsed,
          storedId,
          reconciliationRef: storedRef,
        }, input.continuationSecret);
      }
      return recheck;
    }
    const first = new Set(listedIds);
    const unseen = recheck.ids.filter((id) => !first.has(id));
    if (unseen.length > 0) {
      const extra = await mapPool(unseen, GMAIL_RECONCILE_GET_CONCURRENCY, async (id) => {
        const message = await input.client.getMessage(gmailGetMetadataRequest(id));
        if ((message.id ?? "").trim() !== id) throw new Error("gmail_message_id_mismatch");
        const candidate = parseCandidate(message);
        if (!candidate.ok) throw new Error(candidate.detail);
        return { message, candidate: candidate.candidate };
      });
      for (const item of extra) {
        if (item.candidate.reconciliationRef === storedRef) {
          logReconcile("bounded_scan", scanStarted, { ok: false, reason: "duplicate_correlation_ref" });
          return fail("duplicate_correlation_ref");
        }
      }
    }
  } catch (error) {
    const text = error instanceof Error ? error.message : "gmail_api_error";
    logReconcile("bounded_scan", scanStarted, { ok: false, reason: text });
    if (/permission|403|401|unauthorized/i.test(text)) return fail("gmail_permission_error");
    if (/abort|timeout/i.test(text)) return fail("gmail_timeout");
    if (text === "gmail_message_id_mismatch" || text === "internal_date_missing" || text === "duplicate_correlation_header" || text === "malformed_correlation_header" || text === "from_header_invalid" || text === "to_header_invalid" || text === "subject_header_invalid" || text === "gmail_metadata_missing" || text === "gmail_message_id_missing") {
      return fail(text);
    }
    return fail("gmail_api_error");
  }
  logReconcile("bounded_scan", scanStarted, { ok: true });

  const refHits = parsed.filter((candidate) => candidate.reconciliationRef === storedRef);
  if (refHits.length > 1) {
    logReconcile("result", overallStarted, { ok: false, reason: "duplicate_correlation_ref" });
    return fail("duplicate_correlation_ref");
  }
  if (storedId) {
    const foreign = refHits.filter((candidate) => candidate.id !== storedId);
    if (foreign.length > 0) {
      logReconcile("result", overallStarted, { ok: false, reason: "duplicate_correlation_ref" });
      return fail("duplicate_correlation_ref");
    }
    const direct = parsed.find((candidate) => candidate.id === storedId);
    if (!direct || !candidateMatches(direct, input.target)) {
      logReconcile("result", overallStarted, { ok: false, reason: "direct_message_not_in_window_scan" });
      return fail("direct_message_not_in_window_scan");
    }
    logReconcile("result", overallStarted, { ok: true });
    return {
      ok: true,
      providerMessageId: storedId,
      deliveredRfcMessageId: direct.rfcMessageId.trim(),
      mode: input.mode,
    };
  }
  const matches = parsed.filter((candidate) => candidateMatches(candidate, input.target));
  if (matches.length !== 1) {
    const reason = matches.length === 0 ? "zero_matches" : "multiple_matches";
    logReconcile("result", overallStarted, { ok: false, reason });
    return fail(reason);
  }
  const match = matches[0]!;
  const duplicateIds = parsed.filter((candidate) => candidate.id === match.id);
  if (duplicateIds.length !== 1) {
    logReconcile("result", overallStarted, { ok: false, reason: "duplicate_gmail_resource_id" });
    return fail("duplicate_gmail_resource_id");
  }
  logReconcile("result", overallStarted, { ok: true });
  return {
    ok: true,
    providerMessageId: match.id,
    deliveredRfcMessageId: match.rfcMessageId.trim(),
    mode: input.mode,
  };
}
