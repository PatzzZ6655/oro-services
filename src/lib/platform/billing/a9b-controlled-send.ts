import type { Query } from "@/lib/jobs/queries";
import { enqueueEmailOutbox } from "@/lib/platform/outbox/enqueue";
import { asEmailOutboxRow } from "@/lib/platform/outbox/row";
import { readEmailOutbox } from "@/lib/platform/outbox/store";
import { cancelQueuedEmail } from "@/lib/platform/outbox/state";
import { DEFAULT_ORG_ID, UNDO_SEND_WINDOW_MS, type EmailOutboxRow } from "@/lib/platform/outbox/types";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { redactPriceListSecrets, redactPriceListUnknown } from "@/lib/platform/service-catalogue/price-list-token";
import type { InvoiceBusiness } from "@/lib/platform/invoices/tokens";

/** Default OFF. Only the exact string `true` enables the controlled send path. */
export const INVOICE_A9B_CONTROLLED_SEND_FLAG = "INVOICE_A9B_CONTROLLED_SEND_ENABLED";
export const INVOICE_A9B_ALLOWED_RECIPIENT_ENV = "INVOICE_A9B_ALLOWED_RECIPIENT";
export const A9B_CHANNEL = "tax_invoice";
export const A9B_MAX_REAL_SEND_ATTEMPTS = 4;
export const A9B_SUBJECT_PREFIX = "[A9-TEST]";
export const A9B_ALLOWED_PAT_TEST_ADDRESSES = [
  "zhuyubskl@gmail.com",
  "zhuyubskl@hotmail.com",
] as const;

const A9B_CAP_LOCK = 9040901;

export type A9BMailMessage = {
  from?: string;
  to: string | readonly string[];
  cc?: string | readonly string[] | null;
  bcc?: string | readonly string[] | null;
  replyTo?: string | readonly string[] | null;
  subject: string;
  text: string;
  headers?: Record<string, string>;
};

export type A9BMailTransport = {
  send(message: A9BMailMessage): Promise<
    | { ok: true; messageId?: string }
    | { ok: false; timeout: true; error: string }
    | { ok: false; timeout: false; error: string }
  >;
};

export type A9BSentMailProof = {
  findByMessageId(messageId: string): Promise<{ messageId: string } | null>;
};

export type A9BSendResult = {
  ok: boolean;
  sent: boolean;
  productionSent: boolean;
  blocked: boolean;
  status: string;
  reason: string;
  attempts: number;
  messageId: string;
  row: EmailOutboxRow | null;
};

let runScopedRealSendAttempts = 0;

export function resetA9BRunScopedSendAttempts(): void {
  runScopedRealSendAttempts = 0;
}

export function invoiceA9BControlledSendEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[INVOICE_A9B_CONTROLLED_SEND_FLAG] === "true";
}

export function a9bDeterministicMessageId(outboxId: string, attempt: number): string {
  return `<a9-outbox-${outboxId.trim().toLowerCase()}-a${attempt}@orosvc.com>`;
}

function asList(value: string | readonly string[] | null | undefined): string[] {
  if (value == null) return [];
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  return value.map((item) => item.trim()).filter(Boolean);
}

function allowedPatAddress(value: string): boolean {
  return (A9B_ALLOWED_PAT_TEST_ADDRESSES as readonly string[]).includes(value.trim().toLowerCase());
}

export function configuredA9BRecipient(env: Record<string, string | undefined> = process.env): string | null {
  const configured = (env[INVOICE_A9B_ALLOWED_RECIPIENT_ENV] ?? "").trim().toLowerCase();
  return allowedPatAddress(configured) ? configured : null;
}

/**
 * Final transport-layer hard lock. Exactly one `to` recipient, no cc/bcc/replyTo,
 * and the recipient must be the configured Pat test address.
 */
export function assertA9BTransportHardLock(
  message: A9BMailMessage,
  env: Record<string, string | undefined> = process.env,
): { ok: true; to: string } | { ok: false; reason: string } {
  const allowed = configuredA9BRecipient(env);
  if (!allowed) return { ok: false, reason: "allowed_recipient_required" };
  const to = asList(message.to);
  if (to.length !== 1) return { ok: false, reason: "single_recipient_required" };
  if (asList(message.cc).length > 0) return { ok: false, reason: "cc_rejected" };
  if (asList(message.bcc).length > 0) return { ok: false, reason: "bcc_rejected" };
  if (asList(message.replyTo).length > 0) return { ok: false, reason: "reply_to_rejected" };
  const recipient = to[0]!.toLowerCase();
  if (!allowedPatAddress(recipient) || recipient !== allowed) {
    return { ok: false, reason: "recipient_not_allowlisted" };
  }
  return { ok: true, to: recipient };
}

const REAL_CUSTOMER_MARKERS = [
  /@example\.com$/i,
  /northside/i,
  /property manager/i,
  /\bpm@/i,
  /tenant/i,
];

const BANK_LEAK = /\b(?:bsb|account number|063[- ]?\d{3})\b/i;

export function assertA9BSyntheticOnly(input: {
  subject: string;
  text?: string;
  isSyntheticTest?: boolean;
  invoiceNumber?: string;
  jobMarker?: string;
  metadata?: Record<string, unknown>;
}): { ok: true } | { ok: false; reason: string } {
  if (input.isSyntheticTest !== true) return { ok: false, reason: "synthetic_marker_required" };
  if (!input.subject.startsWith(A9B_SUBJECT_PREFIX)) return { ok: false, reason: "synthetic_subject_required" };
  const invoiceNumber = (input.invoiceNumber ?? "").trim();
  const jobMarker = (input.jobMarker ?? "").trim();
  if (invoiceNumber && !/^TEST[_-]/i.test(invoiceNumber) && !/A9-TEST/i.test(invoiceNumber)) {
    return { ok: false, reason: "synthetic_invoice_required" };
  }
  if (jobMarker && !/synthetic|a9-test|test/i.test(jobMarker)) {
    return { ok: false, reason: "synthetic_job_required" };
  }
  const haystack = `${input.subject}\n${input.text ?? ""}\n${JSON.stringify(input.metadata ?? {})}`;
  if (BANK_LEAK.test(haystack)) return { ok: false, reason: "bank_detail_leak" };
  for (const marker of REAL_CUSTOMER_MARKERS) {
    if (marker.test(haystack) && !/example\.invalid/i.test(haystack)) {
      return { ok: false, reason: "real_customer_data_rejected" };
    }
  }
  return { ok: true };
}

function safeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error ?? "transport error");
  return redactPriceListSecrets(text).slice(0, 240);
}

function emptyResult(reason: string, status: string): A9BSendResult {
  return {
    ok: false,
    sent: false,
    productionSent: false,
    blocked: true,
    status,
    reason,
    attempts: runScopedRealSendAttempts,
    messageId: "",
    row: null,
  };
}

const SELECT_A9B_SQL = `
SELECT id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
       scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
       reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
  FROM platform.email_outbox
 WHERE id = $1::uuid
 FOR UPDATE
`.trim();

const CLAIM_A9B_SQL = `
UPDATE platform.email_outbox
SET status = 'sending',
    claimed_at = $2,
    claim_token = $3,
    attempt_count = attempt_count + 1,
    smtp_message_id = $4,
    payload = payload || $5::jsonb,
    updated_at = $2
WHERE id = $1::uuid
  AND status = 'queued'
  AND claimed_at IS NULL
  AND claim_token IS NULL
  AND canceled_at IS NULL
  AND payload->>'a9bControlledSend' = 'true'
RETURNING
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
`.trim();

const COUNT_A9B_ATTEMPTS_SQL = `
SELECT COALESCE(SUM(attempt_count), 0)::int AS attempts
  FROM platform.email_outbox
 WHERE payload->>'a9bControlledSend' = 'true'
`.trim();

const MARK_UNKNOWN_SQL = `
UPDATE platform.email_outbox
SET status = 'unknown', last_error = $3, smtp_message_id = $4, updated_at = $5
WHERE id = $1::uuid AND status = 'sending' AND claim_token = $2
RETURNING
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
`.trim();

const MARK_SENT_SQL = `
UPDATE platform.email_outbox
SET status = 'sent',
    sent_at = $3,
    smtp_message_id = $4,
    last_error = '',
    payload = payload || $5::jsonb,
    updated_at = $3
WHERE id = $1::uuid AND status IN ('sending', 'unknown') AND ($2::text IS NULL OR claim_token = $2)
RETURNING
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
`.trim();

const MARK_FAILED_SQL = `
UPDATE platform.email_outbox
SET status = 'failed', last_error = $3, updated_at = $4
WHERE id = $1::uuid AND status = 'sending' AND claim_token = $2
RETURNING
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
`.trim();

const CANCEL_A9B_SQL = `
UPDATE platform.email_outbox
SET status = 'canceled', canceled_at = $2, updated_at = $2
WHERE id = $1::uuid
  AND status = 'queued'
  AND claimed_at IS NULL
  AND claim_token IS NULL
  AND payload->>'a9bControlledSend' = 'true'
RETURNING
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
`.trim();

export async function enqueueA9BControlledSend(input: {
  query: Query;
  env?: Record<string, string | undefined>;
  business: InvoiceBusiness;
  invoiceId: string;
  invoiceNumber: string;
  recipient: string;
  subject: string;
  text: string;
  isSyntheticTest: boolean;
  jobMarker?: string;
  now?: Date;
}): Promise<A9BSendResult> {
  const env = input.env ?? process.env;
  if (!invoiceA9BControlledSendEnabled(env)) return emptyResult("controlled_send_off", "disabled");
  const lock = assertA9BTransportHardLock({ to: input.recipient, subject: input.subject, text: input.text }, env);
  if (!lock.ok) return emptyResult(lock.reason, "blocked");
  const synthetic = assertA9BSyntheticOnly({
    subject: input.subject,
    text: input.text,
    isSyntheticTest: input.isSyntheticTest,
    invoiceNumber: input.invoiceNumber,
    jobMarker: input.jobMarker,
  });
  if (!synthetic.ok) return emptyResult(synthetic.reason, "blocked");
  const now = input.now ?? new Date();
  const queued = await enqueueEmailOutbox(input.query, {
    business: input.business,
    channel: A9B_CHANNEL,
    invoiceId: input.invoiceId,
    idempotencyKey: [DEFAULT_ORG_ID, input.business, "a9b", input.invoiceId, input.invoiceNumber].join(":"),
    payload: redactPriceListUnknown({
      a9bControlledSend: true,
      isSyntheticTest: true,
      mockOnly: false,
      isolatedMock: false,
      recipient: lock.to,
      subject: input.subject,
      text: input.text,
      invoiceNumber: input.invoiceNumber,
      jobMarker: input.jobMarker ?? "synthetic-a9-test",
    }) as Record<string, unknown>,
  }, now);
  if (!queued.row) return emptyResult(queued.reason, "blocked");
  return {
    ok: true,
    sent: false,
    productionSent: false,
    blocked: false,
    status: queued.row.status,
    reason: "",
    attempts: runScopedRealSendAttempts,
    messageId: "",
    row: queued.row,
  };
}

export async function cancelA9BControlledSend(input: {
  query: Query;
  outboxId: string;
  now?: Date;
}): Promise<A9BSendResult> {
  const now = input.now ?? new Date();
  return runQueryTransaction(input.query, async (tx) => {
    const locked = await tx<Parameters<typeof asEmailOutboxRow>[0]>(SELECT_A9B_SQL, [input.outboxId]);
    const current = locked[0] ? asEmailOutboxRow(locked[0]) : null;
    if (!current) return emptyResult("missing", "missing");
    if (current.payload.a9bControlledSend !== true) return emptyResult("not_a9b_row", current.status);
    const updated = await tx<Parameters<typeof asEmailOutboxRow>[0]>(CANCEL_A9B_SQL, [input.outboxId, now.toISOString()]);
    const row = updated[0] ? asEmailOutboxRow(updated[0]) : current;
    if (updated[0]) {
      return { ok: true, sent: false, productionSent: false, blocked: false, status: "canceled", reason: "", attempts: runScopedRealSendAttempts, messageId: "", row };
    }
    const fallback = cancelQueuedEmail(current, now);
    return {
      ok: fallback.ok,
      sent: false,
      productionSent: false,
      blocked: !fallback.ok,
      status: fallback.ok ? fallback.row.status : fallback.status,
      reason: fallback.ok ? "" : fallback.reason,
      attempts: runScopedRealSendAttempts,
      messageId: current.smtpMessageId,
      row: fallback.ok ? fallback.row : current,
    };
  });
}

export async function dispatchA9BControlledSend(input: {
  query: Query;
  outboxId: string;
  transport: A9BMailTransport;
  env?: Record<string, string | undefined>;
  now?: Date;
  message?: Partial<A9BMailMessage>;
}): Promise<A9BSendResult> {
  const env = input.env ?? process.env;
  if (!invoiceA9BControlledSendEnabled(env)) return emptyResult("controlled_send_off", "disabled");
  const now = input.now ?? new Date();
  const claimToken = crypto.randomUUID();

  let claimed: EmailOutboxRow | null = null;
  try {
    claimed = await runQueryTransaction(input.query, async (tx) => {
      await tx("SELECT pg_advisory_xact_lock($1)", [A9B_CAP_LOCK]);
      const locked = await tx<Parameters<typeof asEmailOutboxRow>[0]>(SELECT_A9B_SQL, [input.outboxId]);
      const current = locked[0] ? asEmailOutboxRow(locked[0]) : null;
      if (!current) throw Object.assign(new Error("missing"), { code: "A9B" });
      if (current.payload.a9bControlledSend !== true) throw Object.assign(new Error("not_a9b_row"), { code: "A9B" });
      if (current.status === "canceled" || current.canceledAt) {
        throw Object.assign(new Error("canceled"), { code: "A9B_CANCEL" });
      }
      if (current.status === "unknown" || current.status === "sent") {
        throw Object.assign(new Error("blind_retry_forbidden"), { code: "A9B" });
      }
      if (current.status !== "queued") throw Object.assign(new Error("not_queued"), { code: "A9B" });
      if (Date.parse(current.scheduledSendAt) > now.getTime()) {
        throw Object.assign(new Error("undo_window_open"), { code: "A9B" });
      }
      const counted = await tx<{ attempts: number }>(COUNT_A9B_ATTEMPTS_SQL);
      const persistedAttempts = counted[0]?.attempts ?? 0;
      if (persistedAttempts >= A9B_MAX_REAL_SEND_ATTEMPTS || runScopedRealSendAttempts >= A9B_MAX_REAL_SEND_ATTEMPTS) {
        throw Object.assign(new Error("real_send_cap_exceeded"), { code: "A9B" });
      }
      const nextAttempt = current.attemptCount + 1;
      const messageId = a9bDeterministicMessageId(current.id, nextAttempt);
      const recipient = typeof current.payload.recipient === "string" ? current.payload.recipient : "";
      const subject = typeof current.payload.subject === "string" ? current.payload.subject : "";
      const text = typeof current.payload.text === "string" ? current.payload.text : "";
      const lock = assertA9BTransportHardLock({
        to: input.message?.to ?? recipient,
        cc: input.message?.cc,
        bcc: input.message?.bcc,
        replyTo: input.message?.replyTo,
        from: input.message?.from,
        subject: input.message?.subject ?? subject,
        text: input.message?.text ?? text,
      }, env);
      if (!lock.ok) throw Object.assign(new Error(lock.reason), { code: "A9B" });
      const synthetic = assertA9BSyntheticOnly({
        subject: input.message?.subject ?? subject,
        text: input.message?.text ?? text,
        isSyntheticTest: current.payload.isSyntheticTest === true,
        invoiceNumber: typeof current.payload.invoiceNumber === "string" ? current.payload.invoiceNumber : "",
        jobMarker: typeof current.payload.jobMarker === "string" ? current.payload.jobMarker : "",
        metadata: current.payload,
      });
      if (!synthetic.ok) throw Object.assign(new Error(synthetic.reason), { code: "A9B" });
      const updated = await tx<Parameters<typeof asEmailOutboxRow>[0]>(CLAIM_A9B_SQL, [
        current.id,
        now.toISOString(),
        claimToken,
        messageId,
        JSON.stringify({ messageId, a9bAttempt: nextAttempt }),
      ]);
      const row = updated[0] ? asEmailOutboxRow(updated[0]) : null;
      if (!row) throw Object.assign(new Error("claim_conflict"), { code: "A9B" });
      return row;
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "blocked";
    if (reason === "canceled") {
      return { ...emptyResult("canceled", "canceled"), blocked: true };
    }
    return emptyResult(reason, "blocked");
  }

  const messageId = claimed.smtpMessageId || a9bDeterministicMessageId(claimed.id, claimed.attemptCount);
  const recipient = typeof claimed.payload.recipient === "string" ? claimed.payload.recipient : "";
  const outbound: A9BMailMessage = {
    from: input.message?.from,
    to: input.message?.to ?? recipient,
    cc: input.message?.cc,
    bcc: input.message?.bcc,
    replyTo: input.message?.replyTo,
    subject: input.message?.subject ?? String(claimed.payload.subject ?? ""),
    text: input.message?.text ?? String(claimed.payload.text ?? ""),
    headers: { "Message-ID": messageId },
  };
  const finalLock = assertA9BTransportHardLock(outbound, env);
  if (!finalLock.ok) {
    await input.query(MARK_FAILED_SQL, [claimed.id, claimToken, finalLock.reason, now.toISOString()]);
    const stored = await readEmailOutbox(input.query, claimed.id);
    return { ...emptyResult(finalLock.reason, stored?.status ?? "failed"), row: stored, messageId };
  }

  runScopedRealSendAttempts += 1;
  let delivered: Awaited<ReturnType<A9BMailTransport["send"]>>;
  try {
    delivered = await input.transport.send(outbound);
  } catch (error) {
    await input.query(MARK_UNKNOWN_SQL, [claimed.id, claimToken, safeError(error), messageId, now.toISOString()]);
    const stored = await readEmailOutbox(input.query, claimed.id);
    return {
      ok: false,
      sent: false,
      productionSent: false,
      blocked: true,
      status: stored?.status ?? "unknown",
      reason: "unknown",
      attempts: runScopedRealSendAttempts,
      messageId,
      row: stored,
    };
  }

  if (!delivered.ok && delivered.timeout) {
    await input.query(MARK_UNKNOWN_SQL, [claimed.id, claimToken, safeError(delivered.error), messageId, now.toISOString()]);
    const stored = await readEmailOutbox(input.query, claimed.id);
    return {
      ok: false,
      sent: false,
      productionSent: false,
      blocked: true,
      status: stored?.status ?? "unknown",
      reason: "unknown",
      attempts: runScopedRealSendAttempts,
      messageId,
      row: stored,
    };
  }
  if (!delivered.ok) {
    await input.query(MARK_FAILED_SQL, [claimed.id, claimToken, safeError(delivered.error), now.toISOString()]);
    const stored = await readEmailOutbox(input.query, claimed.id);
    return { ...emptyResult(safeError(delivered.error), stored?.status ?? "failed"), row: stored, messageId };
  }

  const updated = await input.query<Parameters<typeof asEmailOutboxRow>[0]>(MARK_SENT_SQL, [
    claimed.id,
    claimToken,
    now.toISOString(),
    messageId,
    JSON.stringify({ confirmedSent: true, proofReference: messageId }),
  ]);
  const stored = updated[0] ? asEmailOutboxRow(updated[0]) : await readEmailOutbox(input.query, claimed.id);
  return {
    ok: stored?.status === "sent",
    sent: stored?.status === "sent",
    productionSent: stored?.status === "sent",
    blocked: stored?.status !== "sent",
    status: stored?.status ?? "sending",
    reason: "",
    attempts: runScopedRealSendAttempts,
    messageId,
    row: stored,
  };
}

/**
 * Reconcile an unknown row by exact Message-ID proof. Confirmed proof marks
 * sent. Unconfirmed proof stays unknown. This never resends.
 */
export async function reconcileUnknownOutbox(input: {
  query: Query;
  outboxId: string;
  proof: A9BSentMailProof;
  now?: Date;
}): Promise<A9BSendResult> {
  const now = input.now ?? new Date();
  const current = await readEmailOutbox(input.query, input.outboxId);
  if (!current) return emptyResult("missing", "missing");
  if (current.status !== "unknown") return emptyResult("not_unknown", current.status);
  const messageId = current.smtpMessageId.trim();
  if (!messageId) return emptyResult("message_id_required", "unknown");
  const found = await input.proof.findByMessageId(messageId);
  if (!found || found.messageId.trim() !== messageId) {
    return {
      ok: false,
      sent: false,
      productionSent: false,
      blocked: true,
      status: "unknown",
      reason: "manual_reconcile_required",
      attempts: runScopedRealSendAttempts,
      messageId,
      row: current,
    };
  }
  const updated = await input.query<Parameters<typeof asEmailOutboxRow>[0]>(MARK_SENT_SQL, [
    current.id,
    current.claimToken,
    now.toISOString(),
    messageId,
    JSON.stringify({ confirmedSent: true, proofReference: messageId }),
  ]);
  const stored = updated[0] ? asEmailOutboxRow(updated[0]) : await readEmailOutbox(input.query, current.id);
  return {
    ok: stored?.status === "sent",
    sent: stored?.status === "sent",
    productionSent: stored?.status === "sent",
    blocked: stored?.status !== "sent",
    status: stored?.status ?? "unknown",
    reason: stored?.status === "sent" ? "" : "manual_reconcile_required",
    attempts: runScopedRealSendAttempts,
    messageId,
    row: stored,
  };
}

export function wrapA9BHardLockedTransport(
  inner: A9BMailTransport,
  env: Record<string, string | undefined> = process.env,
): A9BMailTransport {
  return {
    async send(message) {
      if (!invoiceA9BControlledSendEnabled(env)) {
        return { ok: false, timeout: false, error: "controlled_send_off" };
      }
      const lock = assertA9BTransportHardLock(message, env);
      if (!lock.ok) return { ok: false, timeout: false, error: lock.reason };
      return inner.send({ ...message, to: lock.to });
    },
  };
}

export { UNDO_SEND_WINDOW_MS };
