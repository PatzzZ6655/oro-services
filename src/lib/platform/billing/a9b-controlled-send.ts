import { chmod, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import type { Query } from "@/lib/jobs/queries";
import { enqueueEmailOutbox } from "@/lib/platform/outbox/enqueue";
import { asEmailOutboxRow } from "@/lib/platform/outbox/row";
import { readEmailOutbox } from "@/lib/platform/outbox/store";
import { DEFAULT_ORG_ID, UNDO_SEND_WINDOW_MS, type EmailOutboxRow } from "@/lib/platform/outbox/types";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import type { A9RevisionBoundExport } from "@/lib/platform/invoices/a9-revision-bound-export";
import {
  isA9TrustedRevisionBoundExport,
  issueA9TrustedRevisionBoundExport,
  type A9TrustedRevisionBoundExport,
} from "@/lib/platform/invoices/a9-trusted-artifact";
import { resolveA9CompanionSource } from "@/lib/platform/invoices/a9-companion-source";
import { resolveA9TrustedCopy } from "@/lib/platform/invoices/a9-v4-copy-registry";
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

export type A9BAttachment = {
  filename: string;
  contentType: "application/pdf";
  content: Buffer;
  sha256: string;
};

export type A9BMailMessage = {
  from?: string;
  to: string | readonly string[];
  cc?: string | readonly string[] | null;
  bcc?: string | readonly string[] | null;
  replyTo?: string | readonly string[] | null;
  subject: string;
  text: string;
  attachments: readonly [A9BAttachment, A9BAttachment];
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

export type A9BTrustedSyntheticInvoice = {
  invoiceId: string;
  invoiceNumber: string;
  business: InvoiceBusiness;
  amountExGstCents: number;
  amountIncGstCents: number;
  jobMarker: string;
  isSyntheticTest: true;
};

export type A9BScope = {
  orgId?: string;
  business: InvoiceBusiness;
  invoiceId: string;
  channel?: string;
  testRunId: string;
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

export function isRegisteredSyntheticInvoiceNumber(invoiceNumber: string): boolean {
  const value = invoiceNumber.trim();
  return /^TEST[_-]/i.test(value)
    || /A9-TEST/i.test(value)
    || /^SYNTH-EMB-[A-Z0-9-]+$/i.test(value)
    || /^SYNTH-EMP-[A-Z0-9-]+$/i.test(value);
}

export function a9bBoundSubject(invoiceNumber: string): string {
  return `${A9B_SUBJECT_PREFIX} Tax Invoice ${invoiceNumber.trim()}`;
}

export function a9bBoundBody(invoiceNumber: string): string {
  return `Synthetic A9 test invoice ${invoiceNumber.trim()}.`;
}

/**
 * Final transport-layer hard lock. Exactly one `to` recipient, no cc/bcc/replyTo,
 * ordered dual PDF attachments, and the recipient must be the configured Pat test address.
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
  if (!Array.isArray(message.attachments) || message.attachments.length !== 2) {
    return { ok: false, reason: "dual_pdf_required" };
  }
  const tax = message.attachments[0];
  const companion = message.attachments[1];
  if (!tax?.filename.endsWith("_Tax-Invoice.pdf") || !companion?.filename.endsWith("_Work-Summary.pdf")) {
    return { ok: false, reason: "dual_pdf_required" };
  }
  return { ok: true, to: recipient };
}

const BANK_LEAK = /\b(?:bsb|account number|063[- ]?\d{3})\b/i;

export function assertA9BSyntheticOnly(input: {
  subject: string;
  text?: string;
  invoice: A9BTrustedSyntheticInvoice;
  metadata?: Record<string, unknown>;
}): { ok: true } | { ok: false; reason: string } {
  if (input.invoice.isSyntheticTest !== true) return { ok: false, reason: "synthetic_marker_required" };
  if (!input.subject.startsWith(A9B_SUBJECT_PREFIX)) return { ok: false, reason: "synthetic_subject_required" };
  if (!isRegisteredSyntheticInvoiceNumber(input.invoice.invoiceNumber)) {
    return { ok: false, reason: "synthetic_invoice_required" };
  }
  if (!/synthetic|a9-test/i.test(input.invoice.jobMarker)) {
    return { ok: false, reason: "synthetic_job_required" };
  }
  const haystack = `${input.subject}\n${input.text ?? ""}\n${JSON.stringify(input.metadata ?? {})}`;
  if (BANK_LEAK.test(haystack)) return { ok: false, reason: "bank_detail_leak" };
  if (/northside|property manager|tenant|@example\.com/i.test(haystack)) {
    return { ok: false, reason: "real_customer_data_rejected" };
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

function payloadString(payload: Record<string, unknown>, key: string): string {
  return typeof payload[key] === "string" ? payload[key] : "";
}

export function assertA9BRowScope(row: EmailOutboxRow, scope: A9BScope): string | null {
  if (row.orgId !== (scope.orgId ?? DEFAULT_ORG_ID)) return "scope_mismatch";
  if (row.business !== scope.business) return "scope_mismatch";
  if (row.invoiceId !== scope.invoiceId) return "scope_mismatch";
  if (row.channel !== (scope.channel ?? A9B_CHANNEL)) return "scope_mismatch";
  if (row.payload.a9bControlledTest !== true) return "not_a9b_row";
  if (payloadString(row.payload, "testRunId") !== scope.testRunId) return "scope_mismatch";
  return null;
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
  AND org_id = $6
  AND business = $7
  AND invoice_id = $8
  AND channel = $9
  AND status = 'queued'
  AND claimed_at IS NULL
  AND claim_token IS NULL
  AND canceled_at IS NULL
  AND payload->>'a9bControlledTest' = 'true'
  AND payload->>'testRunId' = $10
RETURNING
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
`.trim();

const COUNT_A9B_ATTEMPTS_SQL = `
SELECT COALESCE(SUM(attempt_count), 0)::int AS attempts
  FROM platform.email_outbox
 WHERE payload->>'a9bControlledTest' = 'true'
`.trim();

const MARK_UNKNOWN_SQL = `
UPDATE platform.email_outbox
SET status = 'unknown', last_error = $3, smtp_message_id = $4, updated_at = $5
WHERE id = $1::uuid AND status = 'sending' AND claim_token = $2
  AND payload->>'a9bControlledTest' = 'true'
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
  AND payload->>'a9bControlledTest' = 'true'
RETURNING
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
`.trim();

const MARK_FAILED_SQL = `
UPDATE platform.email_outbox
SET status = 'failed', last_error = $3, updated_at = $4
WHERE id = $1::uuid AND status = 'sending' AND claim_token = $2
  AND payload->>'a9bControlledTest' = 'true'
RETURNING
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
`.trim();

const CANCEL_A9B_SQL = `
UPDATE platform.email_outbox
SET status = 'canceled', canceled_at = $2, updated_at = $2
WHERE id = $1::uuid
  AND org_id = $3
  AND business = $4
  AND invoice_id = $5
  AND channel = $6
  AND status = 'queued'
  AND claimed_at IS NULL
  AND claim_token IS NULL
  AND payload->>'a9bControlledTest' = 'true'
  AND payload->>'testRunId' = $7
RETURNING
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, attempt_count, last_error, payload, created_at, updated_at
`.trim();

const SAFE_FILENAME = /^[A-Za-z0-9._-]+$/;

export function a9bPrivateTempRoot(): string {
  return join(tmpdir(), "oro-a9b");
}

function assertSafeAttachmentFilename(filename: string): string {
  const base = basename(filename);
  if (base !== filename || !SAFE_FILENAME.test(base) || base.includes("..") || base.includes("/") || base.includes("\\")) {
    throw new Error("attachment_path_rejected");
  }
  return base;
}

async function assertContainedPath(filePath: string, directory: string): Promise<string> {
  const resolvedDir = await realpath(directory);
  const resolvedFile = await realpath(filePath);
  const prefix = resolvedDir.endsWith(sep) ? resolvedDir : `${resolvedDir}${sep}`;
  if (resolvedFile !== resolvedDir && !resolvedFile.startsWith(prefix)) {
    throw new Error("attachment_path_rejected");
  }
  if (!resolvedDir.startsWith(resolve(a9bPrivateTempRoot()))) {
    throw new Error("attachment_path_rejected");
  }
  return resolvedFile;
}

async function writePrivateAttachments(input: {
  invoiceNumber: string;
  taxInvoicePdf: Uint8Array;
  companionPdf: Uint8Array;
}): Promise<{
  directory: string;
  taxPath: string;
  companionPath: string;
  taxSha256: string;
  companionSha256: string;
  taxFilename: string;
  companionFilename: string;
}> {
  const root = a9bPrivateTempRoot();
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700);
  const directory = join(root, crypto.randomUUID());
  await mkdir(directory, { recursive: false, mode: 0o700 });
  await chmod(directory, 0o700);
  const taxFilename = assertSafeAttachmentFilename(`${input.invoiceNumber}_Tax-Invoice.pdf`);
  const companionFilename = assertSafeAttachmentFilename(`${input.invoiceNumber}_Work-Summary.pdf`);
  const taxPath = join(directory, taxFilename);
  const companionPath = join(directory, companionFilename);
  const tax = Buffer.from(input.taxInvoicePdf);
  const companion = Buffer.from(input.companionPdf);
  await writeFile(taxPath, tax, { mode: 0o600 });
  await writeFile(companionPath, companion, { mode: 0o600 });
  await chmod(taxPath, 0o600);
  await chmod(companionPath, 0o600);
  return {
    directory,
    taxPath,
    companionPath,
    taxSha256: sha256PdfBytes(tax),
    companionSha256: sha256PdfBytes(companion),
    taxFilename,
    companionFilename,
  };
}

async function cleanupPrivateAttachments(payload: Record<string, unknown>): Promise<void> {
  const directory = payloadString(payload, "attachmentDir");
  if (!directory) return;
  try {
    const resolved = await realpath(directory);
    if (resolved.startsWith(resolve(a9bPrivateTempRoot()))) {
      await rm(resolved, { recursive: true, force: true });
    }
  } catch {
    // Best-effort cleanup after dispatch.
  }
}

async function readVerifiedAttachments(payload: Record<string, unknown>): Promise<[A9BAttachment, A9BAttachment]> {
  const directory = payloadString(payload, "attachmentDir");
  const taxPath = payloadString(payload, "taxInvoicePath");
  const companionPath = payloadString(payload, "companionPath");
  const taxSha = payloadString(payload, "taxInvoiceSha256");
  const companionSha = payloadString(payload, "companionSha256");
  const taxFilename = assertSafeAttachmentFilename(payloadString(payload, "taxInvoiceFilename"));
  const companionFilename = assertSafeAttachmentFilename(payloadString(payload, "companionFilename"));
  if (!directory || basename(taxPath) !== taxFilename || basename(companionPath) !== companionFilename) {
    throw new Error("attachment_path_rejected");
  }
  const containedTax = await assertContainedPath(taxPath, directory);
  const containedCompanion = await assertContainedPath(companionPath, directory);
  const tax = await readFile(containedTax);
  const companion = await readFile(containedCompanion);
  if (sha256PdfBytes(tax) !== taxSha || sha256PdfBytes(companion) !== companionSha) {
    throw new Error("attachment_hash_mismatch");
  }
  if (taxSha === companionSha) throw new Error("attachment_hash_mismatch");
  return [
    { filename: taxFilename, contentType: "application/pdf", content: tax, sha256: taxSha },
    { filename: companionFilename, contentType: "application/pdf", content: companion, sha256: companionSha },
  ];
}

export function issueA9RegisteredSyntheticFixture(artifact: A9RevisionBoundExport): A9TrustedRevisionBoundExport {
  if (!isRegisteredSyntheticInvoiceNumber(artifact.invoiceNumber)) {
    throw new Error("synthetic_invoice_required");
  }
  const trusted = resolveA9TrustedCopy({ business: artifact.business, kind: artifact.kind });
  const companion = resolveA9CompanionSource(artifact.business, artifact.kind);
  if (artifact.docId !== trusted.docId || artifact.companionSource !== companion.sourceId) {
    throw new Error("trusted_artifact_required");
  }
  return issueA9TrustedRevisionBoundExport({
    ...artifact,
    artifactProvenance: "test_fixture",
  }, "test_fixture");
}

export async function enqueueA9BControlledSend(input: {
  query: Query;
  env?: Record<string, string | undefined>;
  artifact: A9RevisionBoundExport | A9TrustedRevisionBoundExport;
  invoice: A9BTrustedSyntheticInvoice;
  recipient: string;
  testRunId: string;
  now?: Date;
  subject?: string;
  text?: string;
  from?: string;
  isSyntheticTest?: boolean;
  transportMode?: "isolated_mock" | "real";
}): Promise<A9BSendResult> {
  const env = input.env ?? process.env;
  if (!invoiceA9BControlledSendEnabled(env)) return emptyResult("controlled_send_off", "disabled");
  if (input.subject !== undefined || input.text !== undefined || input.from !== undefined || input.isSyntheticTest !== undefined) {
    return emptyResult("caller_mutated_payload", "blocked");
  }
  if (!input.artifact || !input.invoice || input.invoice.isSyntheticTest !== true) {
    return emptyResult("trusted_artifact_required", "blocked");
  }
  if (!isA9TrustedRevisionBoundExport(input.artifact)) {
    return emptyResult("trusted_artifact_required", "blocked");
  }
  const transportMode = input.transportMode ?? "isolated_mock";
  if (transportMode !== "isolated_mock" && input.artifact.artifactProvenance === "test_fixture") {
    return emptyResult("fixture_artifact_forbidden_for_real_send", "blocked");
  }
  if (transportMode !== "isolated_mock" && input.artifact.artifactProvenance !== "live_export") {
    return emptyResult("fixture_artifact_forbidden_for_real_send", "blocked");
  }
  if (input.artifact.companionSource === input.artifact.docId
    || sha256PdfBytes(input.artifact.taxInvoicePdf) === sha256PdfBytes(input.artifact.companionPdf)) {
    return emptyResult("companion_source_rejected", "blocked");
  }
  if (
    input.artifact.business !== input.invoice.business
    || input.artifact.invoiceNumber !== input.invoice.invoiceNumber
    || input.artifact.amountExGstCents !== input.invoice.amountExGstCents
    || input.artifact.amountIncGstCents !== input.invoice.amountIncGstCents
  ) {
    return emptyResult("artifact_invoice_mismatch", "blocked");
  }
  if (sha256PdfBytes(input.artifact.taxInvoicePdf) !== input.artifact.pdfSha256
    || sha256PdfBytes(input.artifact.companionPdf) !== input.artifact.companionSha256) {
    return emptyResult("attachment_hash_mismatch", "blocked");
  }
  const subject = a9bBoundSubject(input.invoice.invoiceNumber);
  const text = a9bBoundBody(input.invoice.invoiceNumber);
  const lock = assertA9BTransportHardLock({
    to: input.recipient,
    subject,
    text,
    attachments: [
      { filename: `${input.invoice.invoiceNumber}_Tax-Invoice.pdf`, contentType: "application/pdf", content: Buffer.from(input.artifact.taxInvoicePdf), sha256: input.artifact.pdfSha256 },
      { filename: `${input.invoice.invoiceNumber}_Work-Summary.pdf`, contentType: "application/pdf", content: Buffer.from(input.artifact.companionPdf), sha256: input.artifact.companionSha256 },
    ],
  }, env);
  if (!lock.ok) return emptyResult(lock.reason, "blocked");
  const synthetic = assertA9BSyntheticOnly({ subject, text, invoice: input.invoice });
  if (!synthetic.ok) return emptyResult(synthetic.reason, "blocked");
  const stored = await writePrivateAttachments({
    invoiceNumber: input.invoice.invoiceNumber,
    taxInvoicePdf: input.artifact.taxInvoicePdf,
    companionPdf: input.artifact.companionPdf,
  });
  if (stored.taxSha256 !== input.artifact.pdfSha256 || stored.companionSha256 !== input.artifact.companionSha256) {
    return emptyResult("attachment_hash_mismatch", "blocked");
  }
  const now = input.now ?? new Date();
  const queued = await enqueueEmailOutbox(input.query, {
    business: input.invoice.business,
    channel: A9B_CHANNEL,
    invoiceId: input.invoice.invoiceId,
    idempotencyKey: [DEFAULT_ORG_ID, input.invoice.business, "a9b", input.invoice.invoiceId, input.invoice.invoiceNumber, input.testRunId].join(":"),
    payload: redactPriceListUnknown({
      a9bControlledTest: true,
      a9bControlledSend: true,
      isolatedMock: transportMode === "isolated_mock",
      artifactProvenance: input.artifact.artifactProvenance,
      isSyntheticTest: true,
      mockOnly: false,
      testRunId: input.testRunId,
      recipient: lock.to,
      subject,
      text,
      invoiceNumber: input.invoice.invoiceNumber,
      jobMarker: input.invoice.jobMarker,
      business: input.invoice.business,
      amountExGstCents: input.invoice.amountExGstCents,
      amountIncGstCents: input.invoice.amountIncGstCents,
      revisionId: input.artifact.liveRevisionId,
      taxInvoiceSha256: stored.taxSha256,
      companionSha256: stored.companionSha256,
      attachmentDir: stored.directory,
      taxInvoicePath: stored.taxPath,
      companionPath: stored.companionPath,
      taxInvoiceFilename: stored.taxFilename,
      companionFilename: stored.companionFilename,
      companionSource: input.artifact.companionSource,
    }) as Record<string, unknown>,
  }, now);
  if (!queued.row) return emptyResult(queued.reason, "blocked");
  const serialised = JSON.stringify(queued.row.payload);
  if (serialised.includes("contentBase64") || serialised.includes("%PDF")) {
    return emptyResult("payload_pdf_leak", "blocked");
  }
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
  scope: A9BScope;
  now?: Date;
}): Promise<A9BSendResult> {
  const now = input.now ?? new Date();
  return runQueryTransaction(input.query, async (tx) => {
    const locked = await tx<Parameters<typeof asEmailOutboxRow>[0]>(SELECT_A9B_SQL, [input.outboxId]);
    const current = locked[0] ? asEmailOutboxRow(locked[0]) : null;
    if (!current) return emptyResult("missing", "missing");
    const scopeError = assertA9BRowScope(current, input.scope);
    if (scopeError) return emptyResult(scopeError, current.status);
    const updated = await tx<Parameters<typeof asEmailOutboxRow>[0]>(CANCEL_A9B_SQL, [
      input.outboxId,
      now.toISOString(),
      input.scope.orgId ?? DEFAULT_ORG_ID,
      input.scope.business,
      input.scope.invoiceId,
      input.scope.channel ?? A9B_CHANNEL,
      input.scope.testRunId,
    ]);
    const row = updated[0] ? asEmailOutboxRow(updated[0]) : current;
    if (!updated[0]) return emptyResult("cancel_conflict", current.status);
    await cleanupPrivateAttachments(current.payload);
    return { ok: true, sent: false, productionSent: false, blocked: false, status: "canceled", reason: "", attempts: runScopedRealSendAttempts, messageId: "", row };
  });
}

export async function dispatchA9BControlledSend(input: {
  query: Query;
  outboxId: string;
  scope: A9BScope;
  transport: A9BMailTransport;
  env?: Record<string, string | undefined>;
  now?: Date;
  message?: Partial<A9BMailMessage>;
  transportMode?: "isolated_mock" | "real";
}): Promise<A9BSendResult> {
  const env = input.env ?? process.env;
  if (!invoiceA9BControlledSendEnabled(env)) return emptyResult("controlled_send_off", "disabled");
  if (input.message) return emptyResult("caller_mutated_payload", "blocked");
  const now = input.now ?? new Date();
  const claimToken = crypto.randomUUID();

  let claimed: EmailOutboxRow | null = null;
  try {
    claimed = await runQueryTransaction(input.query, async (tx) => {
      await tx("SELECT pg_advisory_xact_lock($1)", [A9B_CAP_LOCK]);
      const locked = await tx<Parameters<typeof asEmailOutboxRow>[0]>(SELECT_A9B_SQL, [input.outboxId]);
      const current = locked[0] ? asEmailOutboxRow(locked[0]) : null;
      if (!current) throw Object.assign(new Error("missing"), { code: "A9B" });
      const scopeError = assertA9BRowScope(current, input.scope);
      if (scopeError) throw Object.assign(new Error(scopeError), { code: "A9B" });
      if (current.status === "canceled" || current.canceledAt) {
        throw Object.assign(new Error("canceled"), { code: "A9B_CANCEL" });
      }
      if (current.status === "unknown" || current.status === "sent") {
        throw Object.assign(new Error("blind_retry_forbidden"), { code: "A9B" });
      }
      if (current.status !== "queued") throw Object.assign(new Error("not_queued"), { code: "A9B" });
      const transportMode = input.transportMode ?? (current.payload.isolatedMock === true ? "isolated_mock" : "real");
      if (transportMode !== "isolated_mock" && payloadString(current.payload, "artifactProvenance") === "test_fixture") {
        throw Object.assign(new Error("fixture_artifact_forbidden_for_real_send"), { code: "A9B" });
      }
      if (transportMode !== "isolated_mock" && payloadString(current.payload, "artifactProvenance") !== "live_export") {
        throw Object.assign(new Error("fixture_artifact_forbidden_for_real_send"), { code: "A9B" });
      }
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
      const updated = await tx<Parameters<typeof asEmailOutboxRow>[0]>(CLAIM_A9B_SQL, [
        current.id,
        now.toISOString(),
        claimToken,
        messageId,
        JSON.stringify({ messageId, a9bAttempt: nextAttempt }),
        input.scope.orgId ?? DEFAULT_ORG_ID,
        input.scope.business,
        input.scope.invoiceId,
        input.scope.channel ?? A9B_CHANNEL,
        input.scope.testRunId,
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
  let attachments: [A9BAttachment, A9BAttachment];
  try {
    attachments = await readVerifiedAttachments(claimed.payload);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "attachment_hash_mismatch";
    await input.query(MARK_FAILED_SQL, [claimed.id, claimToken, reason, now.toISOString()]);
    const stored = await readEmailOutbox(input.query, claimed.id);
    await cleanupPrivateAttachments(claimed.payload);
    return { ...emptyResult(reason, stored?.status ?? "failed"), row: stored, messageId };
  }

  const outbound: A9BMailMessage = {
    to: payloadString(claimed.payload, "recipient"),
    subject: payloadString(claimed.payload, "subject"),
    text: payloadString(claimed.payload, "text"),
    attachments,
    headers: { "Message-ID": messageId },
  };
  const finalLock = assertA9BTransportHardLock(outbound, env);
  if (!finalLock.ok) {
    await input.query(MARK_FAILED_SQL, [claimed.id, claimToken, finalLock.reason, now.toISOString()]);
    const stored = await readEmailOutbox(input.query, claimed.id);
    await cleanupPrivateAttachments(claimed.payload);
    return { ...emptyResult(finalLock.reason, stored?.status ?? "failed"), row: stored, messageId };
  }

  runScopedRealSendAttempts += 1;
  let delivered: Awaited<ReturnType<A9BMailTransport["send"]>>;
  try {
    delivered = await input.transport.send(outbound);
  } catch (error) {
    await input.query(MARK_UNKNOWN_SQL, [claimed.id, claimToken, safeError(error), messageId, now.toISOString()]);
    const stored = await readEmailOutbox(input.query, claimed.id);
    await cleanupPrivateAttachments(claimed.payload);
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
    await cleanupPrivateAttachments(claimed.payload);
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
    await cleanupPrivateAttachments(claimed.payload);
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
  await cleanupPrivateAttachments(claimed.payload);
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

export async function reconcileUnknownOutbox(input: {
  query: Query;
  outboxId: string;
  scope: A9BScope;
  proof: A9BSentMailProof;
  now?: Date;
}): Promise<A9BSendResult> {
  const now = input.now ?? new Date();
  return runQueryTransaction(input.query, async (tx) => {
    const locked = await tx<Parameters<typeof asEmailOutboxRow>[0]>(SELECT_A9B_SQL, [input.outboxId]);
    const current = locked[0] ? asEmailOutboxRow(locked[0]) : null;
    if (!current) return emptyResult("missing", "missing");
    const scopeError = assertA9BRowScope(current, input.scope);
    if (scopeError) return emptyResult(scopeError, current.status);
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
    const updated = await tx<Parameters<typeof asEmailOutboxRow>[0]>(MARK_SENT_SQL, [
      current.id,
      current.claimToken,
      now.toISOString(),
      messageId,
      JSON.stringify({ confirmedSent: true, proofReference: messageId }),
    ]);
    const stored = updated[0] ? asEmailOutboxRow(updated[0]) : current;
    return {
      ok: stored.status === "sent",
      sent: stored.status === "sent",
      productionSent: stored.status === "sent",
      blocked: stored.status !== "sent",
      status: stored.status,
      reason: stored.status === "sent" ? "" : "manual_reconcile_required",
      attempts: runScopedRealSendAttempts,
      messageId,
      row: stored,
    };
  });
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
