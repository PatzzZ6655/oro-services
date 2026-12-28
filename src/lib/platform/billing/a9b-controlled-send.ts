import { chmod, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import type { Query } from "@/lib/jobs/queries";
import { enqueueEmailOutbox } from "@/lib/platform/outbox/enqueue";
import { asEmailOutboxRow } from "@/lib/platform/outbox/row";
import { readEmailOutbox } from "@/lib/platform/outbox/store";
import { DEFAULT_ORG_ID, EMAIL_OUTBOX_REF_HEADER, UNDO_SEND_WINDOW_MS, type EmailOutboxRow } from "@/lib/platform/outbox/types";
import { a9bLogicalSendKey } from "@/lib/platform/outbox/logical-send-key";
import { detectA9B2SchemaReady } from "@/lib/platform/outbox/schema-ready";
import {
  configuredGmailMailbox,
  configuredGmailOauthScope,
  configuredGmailReconcileMode,
  invoiceA9BGmailUnknownReconcileEnabled,
  reconcileGmailSentByOutboxRef,
  type GmailReconcileClient,
} from "@/lib/platform/outbox/gmail-reconcile";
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

export type A9BTransportKind = "smtp_465" | "gmail_api_https";

export type A9BMailTransport = {
  kind?: A9BTransportKind;
  send(message: A9BMailMessage): Promise<
    | { ok: true; messageId?: string; providerMessageId?: string; deliveredRfcMessageId?: string; httpStatus?: number }
    | { ok: false; timeout: true; error: string }
    | { ok: false; timeout: false; error: string; httpStatus?: number; preAcceptRejected?: boolean }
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

export function a9bCompanyFromHeader(business: InvoiceBusiness): string {
  return business === "emporo"
    ? "Emporo Plumbing <info.emporo@orosvc.com>"
    : "Emoro Building <info.emoro@orosvc.com>";
}

function transportKindOf(transport: A9BMailTransport, fallback?: string): A9BTransportKind {
  if (transport.kind === "gmail_api_https" || transport.kind === "smtp_465") return transport.kind;
  if (fallback === "gmail_api_https" || fallback === "smtp_465") return fallback;
  return "smtp_465";
}

function validProviderMessageId(value: string | undefined): string {
  return (value ?? "").trim();
}

function verifiedDeliveredRfcMessageId(value: string | undefined): string {
  return (value ?? "").trim();
}

function provablePreAcceptRejection(result: { timeout: false; error: string; httpStatus?: number; preAcceptRejected?: boolean }): boolean {
  if (result.preAcceptRejected === true) return true;
  return result.httpStatus === 400 || result.httpStatus === 401 || result.httpStatus === 403 || result.httpStatus === 422;
}

async function requireA9B2Schema(query: Query): Promise<boolean> {
  return detectA9B2SchemaReady(query);
}

function a9bIdempotencyKey(input: {
  business: string;
  invoiceId: string;
  invoiceNumber: string;
  revisionKey?: string;
}): string {
  const parts = [DEFAULT_ORG_ID, input.business, "a9b", input.invoiceId, input.invoiceNumber];
  const revision = (input.revisionKey ?? "").trim();
  if (revision) parts.push(`rev:${revision}`);
  return parts.join(":");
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

const A9B_ROW_COLUMNS = `
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, logical_send_key, provider_message_id, delivered_rfc_message_id,
  transport, revision_key, attempt_count, last_error, payload, created_at, updated_at
`.trim();

const SELECT_A9B_SQL = `
SELECT ${A9B_ROW_COLUMNS}
  FROM platform.email_outbox
 WHERE id = $1::uuid
 FOR UPDATE
`.trim();

const SELECT_A9B_UNLOCKED_SQL = `
SELECT ${A9B_ROW_COLUMNS}
  FROM platform.email_outbox
 WHERE id = $1::uuid
`.trim();

const CLAIM_A9B_SQL = `
UPDATE platform.email_outbox
SET status = 'sending',
    claimed_at = $2,
    claim_token = $3,
    attempt_count = attempt_count + 1,
    smtp_message_id = $4,
    payload = payload || $5::jsonb,
    transport = CASE WHEN $11 <> '' THEN $11 ELSE transport END,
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
  ${A9B_ROW_COLUMNS}
`.trim();

const COUNT_A9B_ATTEMPTS_SQL = `
SELECT COALESCE(SUM(attempt_count), 0)::int AS attempts
  FROM platform.email_outbox
 WHERE payload->>'a9bControlledTest' = 'true'
`.trim();

const COUNT_A9B_LEDGER_SQL = `
SELECT COUNT(*)::int AS attempts
  FROM platform.email_send_attempt_ledger
`.trim();

const INSERT_A9B_LEDGER_SQL = `
INSERT INTO platform.email_send_attempt_ledger (
  org_id, business, logical_send_key, outbox_id, claim_token, attempt_no, transport
) VALUES ($1, $2, $3, $4::uuid, $5, $6, $7)
`.trim();

const MARK_UNKNOWN_SQL = `
UPDATE platform.email_outbox
SET status = 'unknown', last_error = $3, smtp_message_id = $4, updated_at = $5
WHERE id = $1::uuid AND status = 'sending' AND claim_token = $2
  AND payload->>'a9bControlledTest' = 'true'
RETURNING
  ${A9B_ROW_COLUMNS}
`.trim();

const MARK_SENT_SQL = `
UPDATE platform.email_outbox
SET status = 'sent',
    sent_at = $3,
    smtp_message_id = $4,
    last_error = '',
    payload = payload || $5::jsonb,
    provider_message_id = CASE WHEN $6 <> '' THEN $6 ELSE provider_message_id END,
    delivered_rfc_message_id = CASE WHEN $7 <> '' THEN $7 ELSE delivered_rfc_message_id END,
    updated_at = $3
WHERE id = $1::uuid AND status IN ('sending', 'unknown') AND ($2::text IS NULL OR claim_token = $2)
  AND payload->>'a9bControlledTest' = 'true'
RETURNING
  ${A9B_ROW_COLUMNS}
`.trim();

const CAS_UNKNOWN_TO_SENT_SQL = `
UPDATE platform.email_outbox
SET status = 'sent',
    sent_at = $4,
    last_error = '',
    payload = payload || $5::jsonb,
    provider_message_id = CASE WHEN $6 <> '' THEN $6 ELSE provider_message_id END,
    delivered_rfc_message_id = CASE WHEN $7 <> '' THEN $7 ELSE delivered_rfc_message_id END,
    updated_at = $4
WHERE id = $1::uuid
  AND status = 'unknown'
  AND claim_token = $2
  AND reconciliation_ref = $3
  AND payload->>'a9bControlledTest' = 'true'
RETURNING
  ${A9B_ROW_COLUMNS}
`.trim();

const MARK_FAILED_SQL = `
UPDATE platform.email_outbox
SET status = 'failed', last_error = $3, updated_at = $4
WHERE id = $1::uuid AND status = 'sending' AND claim_token = $2
  AND payload->>'a9bControlledTest' = 'true'
RETURNING
  ${A9B_ROW_COLUMNS}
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
  ${A9B_ROW_COLUMNS}
`.trim();

const INSERT_REVISION_AUTH_SQL = `
INSERT INTO platform.email_send_revision_auth (
  org_id, business, logical_send_key, revision_key,
  approved_live_revision_id, approved_tax_pdf_sha256, approved_companion_pdf_sha256,
  approved_recipient, authorized_by, reason
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
ON CONFLICT (org_id, business, logical_send_key, revision_key) DO NOTHING
RETURNING id::text AS id
`.trim();

const SELECT_REVISION_AUTH_SQL = `
SELECT id::text AS id, approved_live_revision_id, approved_tax_pdf_sha256,
       approved_companion_pdf_sha256, approved_recipient, authorized_by, reason,
       consumed_at, consumed_by_outbox_id::text AS consumed_by_outbox_id
  FROM platform.email_send_revision_auth
 WHERE org_id = $1 AND business = $2 AND logical_send_key = $3 AND revision_key = $4
 FOR UPDATE
`.trim();

const CONSUME_REVISION_AUTH_SQL = `
UPDATE platform.email_send_revision_auth
   SET consumed_at = $5, consumed_by_outbox_id = $6::uuid
 WHERE org_id = $1 AND business = $2 AND logical_send_key = $3 AND revision_key = $4
   AND consumed_at IS NULL
   AND consumed_by_outbox_id IS NULL
RETURNING id::text AS id
`.trim();

const SELECT_UNRESOLVED_FAMILY_SEND_SQL = `
SELECT id::text AS id, status, logical_send_key
  FROM platform.email_outbox
 WHERE org_id = $1
   AND business = $2
   AND (logical_send_key = $3 OR logical_send_key LIKE $3 || ':rev:%')
   AND status IN ('queued', 'sending', 'unknown')
 LIMIT 1
`.trim();

const SELECT_CONSUMED_REVISION_AUTH_SQL = `
SELECT id::text AS id
  FROM platform.email_send_revision_auth
 WHERE org_id = $1
   AND business = $2
   AND logical_send_key = $3
   AND revision_key = $4
   AND consumed_by_outbox_id = $5::uuid
   AND consumed_at IS NOT NULL
 LIMIT 1
`.trim();

let revisionConsumeTestHook: (() => Promise<void>) | null = null;

export function setA9BRevisionConsumeTestHook(hook: (() => Promise<void>) | null): void {
  revisionConsumeTestHook = hook;
}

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
  transportKind?: A9BTransportKind;
  revisionKey?: string;
}): Promise<A9BSendResult> {
  const env = input.env ?? process.env;
  if (!invoiceA9BControlledSendEnabled(env)) return emptyResult("controlled_send_off", "disabled");
  if (!(await requireA9B2Schema(input.query))) return emptyResult("schema_067_required", "blocked");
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
  const revisionKey = input.revisionKey?.trim() || "";
  const logicalSendKey = a9bLogicalSendKey({
    business: input.invoice.business,
    invoiceId: input.invoice.invoiceId,
    invoiceNumber: input.invoice.invoiceNumber,
    revisionKey,
  });
  const fromHeader = a9bCompanyFromHeader(input.invoice.business);
  const baseLogicalSendKey = a9bLogicalSendKey({
    business: input.invoice.business,
    invoiceId: input.invoice.invoiceId,
    invoiceNumber: input.invoice.invoiceNumber,
  });
  let queued: Awaited<ReturnType<typeof enqueueEmailOutbox>>;
  try {
    queued = await runQueryTransaction(input.query, async (tx) => {
      await tx("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [baseLogicalSendKey]);
      const unresolved = await tx<{ id: string; status: string; logical_send_key: string }>(SELECT_UNRESOLVED_FAMILY_SEND_SQL, [
        DEFAULT_ORG_ID,
        input.invoice.business,
        baseLogicalSendKey,
      ]);
      if (unresolved[0]) {
        throw Object.assign(new Error(
          unresolved[0].logical_send_key === logicalSendKey ? "logical_send_exists" : "prior_send_unresolved",
        ), { code: "A9B" });
      }
      if (revisionKey) {
        const authorized = await tx<{
          id: string;
          approved_live_revision_id: string;
          approved_tax_pdf_sha256: string;
          approved_companion_pdf_sha256: string;
          approved_recipient: string;
          authorized_by: string;
          reason: string;
          consumed_at: string | Date | null;
          consumed_by_outbox_id: string | null;
        }>(SELECT_REVISION_AUTH_SQL, [
          DEFAULT_ORG_ID,
          input.invoice.business,
          baseLogicalSendKey,
          revisionKey,
        ]);
        const auth = authorized[0];
        if (!auth || auth.consumed_at || auth.consumed_by_outbox_id) {
          throw Object.assign(new Error(auth?.consumed_at || auth?.consumed_by_outbox_id ? "revision_authorization_consumed" : "revision_authorization_required"), { code: "A9B" });
        }
        if (!auth.authorized_by.trim() || !auth.reason.trim()) {
          throw Object.assign(new Error("revision_authorization_required"), { code: "A9B" });
        }
        if (
          auth.approved_live_revision_id !== input.artifact.liveRevisionId
          || auth.approved_tax_pdf_sha256 !== input.artifact.pdfSha256
          || auth.approved_companion_pdf_sha256 !== input.artifact.companionSha256
          || auth.approved_recipient.trim().toLowerCase() !== lock.to
        ) {
          throw Object.assign(new Error("revision_authorization_mismatch"), { code: "A9B" });
        }
      }
      const inserted = await enqueueEmailOutbox(tx, {
        business: input.invoice.business,
        channel: A9B_CHANNEL,
        invoiceId: input.invoice.invoiceId,
        idempotencyKey: a9bIdempotencyKey({
          business: input.invoice.business,
          invoiceId: input.invoice.invoiceId,
          invoiceNumber: input.invoice.invoiceNumber,
          revisionKey,
        }),
        logicalSendKey,
        transport: input.transportKind ?? "",
        revisionKey,
        payload: redactPriceListUnknown({
          a9bControlledTest: true,
          a9bControlledSend: true,
          isolatedMock: transportMode === "isolated_mock",
          artifactProvenance: input.artifact.artifactProvenance,
          isSyntheticTest: true,
          mockOnly: false,
          testRunId: input.testRunId,
          recipient: lock.to,
          from: fromHeader,
          subject,
          text,
          invoiceNumber: input.invoice.invoiceNumber,
          logicalSendKey,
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
      if (!inserted.queued || !inserted.row) {
        throw Object.assign(new Error(inserted.reason === "This email is already queued." ? "logical_send_exists" : (inserted.reason || "blocked")), { code: "A9B" });
      }
      if (revisionKey) {
        if (revisionConsumeTestHook) await revisionConsumeTestHook();
        const consumed = await tx<{ id: string }>(CONSUME_REVISION_AUTH_SQL, [
          DEFAULT_ORG_ID,
          input.invoice.business,
          baseLogicalSendKey,
          revisionKey,
          now.toISOString(),
          inserted.row.id,
        ]);
        if (consumed.length !== 1) {
          throw Object.assign(new Error("revision_authorization_consumed"), { code: "A9B" });
        }
      }
      return inserted;
    });
  } catch (error) {
    await cleanupPrivateAttachments({ attachmentDir: stored.directory });
    const reason = error instanceof Error ? error.message : "blocked";
    return emptyResult(reason, "blocked");
  }
  if (!queued.queued || !queued.row) {
    await cleanupPrivateAttachments({
      attachmentDir: stored.directory,
    });
    return emptyResult(queued.reason === "This email is already queued." ? "logical_send_exists" : (queued.reason || "blocked"), "blocked");
  }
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
  if (!(await requireA9B2Schema(input.query))) return emptyResult("schema_067_required", "blocked");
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
  if (!(await requireA9B2Schema(input.query))) return emptyResult("schema_067_required", "blocked");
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
      if (current.status === "sending") {
        throw Object.assign(new Error("stranded_sending"), { code: "A9B" });
      }
      if (current.status !== "queued") throw Object.assign(new Error("not_queued"), { code: "A9B" });
      if (current.revisionKey) {
        const consumed = await tx<{ id: string }>(SELECT_CONSUMED_REVISION_AUTH_SQL, [
          current.orgId,
          current.business,
          a9bLogicalSendKey({
            business: current.business,
            invoiceId: current.invoiceId ?? "",
            invoiceNumber: payloadString(current.payload, "invoiceNumber"),
          }),
          current.revisionKey,
          current.id,
        ]);
        if (!consumed[0]) throw Object.assign(new Error("revision_authorization_unconsumed"), { code: "A9B" });
      }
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
      const ledger = await tx<{ attempts: number }>(COUNT_A9B_LEDGER_SQL);
      const persistedAttempts = counted[0]?.attempts ?? 0;
      const ledgerAttempts = ledger[0]?.attempts ?? 0;
      if (
        persistedAttempts >= A9B_MAX_REAL_SEND_ATTEMPTS
        || ledgerAttempts >= A9B_MAX_REAL_SEND_ATTEMPTS
        || runScopedRealSendAttempts >= A9B_MAX_REAL_SEND_ATTEMPTS
      ) {
        throw Object.assign(new Error("real_send_cap_exceeded"), { code: "A9B" });
      }
      const nextAttempt = current.attemptCount + 1;
      const messageId = a9bDeterministicMessageId(current.id, nextAttempt);
      const kind = transportKindOf(input.transport, current.transport);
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
        kind,
      ]);
      const row = updated[0] ? asEmailOutboxRow(updated[0]) : null;
      if (!row) throw Object.assign(new Error("claim_conflict"), { code: "A9B" });
      await tx(INSERT_A9B_LEDGER_SQL, [
        row.orgId,
        row.business,
        row.logicalSendKey || a9bLogicalSendKey({
          business: row.business,
          invoiceId: row.invoiceId ?? "",
          invoiceNumber: payloadString(row.payload, "invoiceNumber"),
          revisionKey: row.revisionKey,
        }),
        row.id,
        claimToken,
        nextAttempt,
        kind,
      ]);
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
    from: payloadString(claimed.payload, "from") || a9bCompanyFromHeader(claimed.business),
    to: payloadString(claimed.payload, "recipient"),
    subject: payloadString(claimed.payload, "subject"),
    text: payloadString(claimed.payload, "text"),
    attachments,
    headers: {
      "Message-ID": messageId,
      [EMAIL_OUTBOX_REF_HEADER]: claimed.reconciliationRef,
    },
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
    if (provablePreAcceptRejection(delivered)) {
      await input.query(MARK_FAILED_SQL, [claimed.id, claimToken, safeError(delivered.error), now.toISOString()]);
      const stored = await readEmailOutbox(input.query, claimed.id);
      await cleanupPrivateAttachments(claimed.payload);
      return { ...emptyResult(safeError(delivered.error), stored?.status ?? "failed"), row: stored, messageId };
    }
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

  const kind = transportKindOf(input.transport, claimed.transport);
  const providerMessageId = validProviderMessageId(delivered.providerMessageId);
  if (kind === "gmail_api_https" && !providerMessageId) {
    await input.query(MARK_UNKNOWN_SQL, [claimed.id, claimToken, "gmail_api_missing_provider_id", messageId, now.toISOString()]);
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
  const deliveredRfcMessageId = verifiedDeliveredRfcMessageId(delivered.deliveredRfcMessageId);

  let stored: EmailOutboxRow | null = null;
  try {
    const updated = await input.query<Parameters<typeof asEmailOutboxRow>[0]>(MARK_SENT_SQL, [
      claimed.id,
      claimToken,
      now.toISOString(),
      messageId,
      JSON.stringify({
        confirmedSent: true,
        proofReference: providerMessageId || deliveredRfcMessageId || messageId,
        platformSendAccepted: true,
        inboxDeliveryProven: false,
      }),
      providerMessageId,
      deliveredRfcMessageId,
    ]);
    stored = updated[0] ? asEmailOutboxRow(updated[0]) : await readEmailOutbox(input.query, claimed.id);
  } catch {
    try {
      await input.query(MARK_UNKNOWN_SQL, [claimed.id, claimToken, "post_send_commit_failed", messageId, now.toISOString()]);
    } catch {
      // Leave the row stranded in sending for manual verification. Never requeue.
    }
    stored = await readEmailOutbox(input.query, claimed.id);
    await cleanupPrivateAttachments(claimed.payload);
    return {
      ok: false,
      sent: false,
      productionSent: false,
      blocked: true,
      status: stored?.status ?? "sending",
      reason: "unknown",
      attempts: runScopedRealSendAttempts,
      messageId,
      row: stored,
    };
  }
  await cleanupPrivateAttachments(claimed.payload);
  if (stored?.status !== "sent") {
    try {
      await input.query(MARK_UNKNOWN_SQL, [claimed.id, claimToken, "post_send_commit_failed", messageId, now.toISOString()]);
    } catch {
      // Leave stranded in sending.
    }
    stored = await readEmailOutbox(input.query, claimed.id);
    return {
      ok: false,
      sent: false,
      productionSent: false,
      blocked: true,
      status: stored?.status ?? "sending",
      reason: "unknown",
      attempts: runScopedRealSendAttempts,
      messageId,
      row: stored,
    };
  }
  return {
    ok: true,
    sent: true,
    productionSent: true,
    blocked: false,
    status: "sent",
    reason: "",
    attempts: runScopedRealSendAttempts,
    messageId: stored.smtpMessageId || messageId,
    row: stored,
  };
}

function unknownManual(row: EmailOutboxRow, reason = "manual_reconcile_required"): A9BSendResult {
  return {
    ok: false,
    sent: false,
    productionSent: false,
    blocked: true,
    status: "unknown",
    reason,
    attempts: runScopedRealSendAttempts,
    messageId: row.smtpMessageId,
    row,
  };
}

async function readA9BRow(query: Query, outboxId: string): Promise<EmailOutboxRow | null> {
  const rows = await query<Parameters<typeof asEmailOutboxRow>[0]>(SELECT_A9B_UNLOCKED_SQL, [outboxId]);
  return rows[0] ? asEmailOutboxRow(rows[0]) : null;
}

async function casUnknownToSent(input: {
  query: Query;
  row: EmailOutboxRow;
  now: Date;
  providerMessageId: string;
  deliveredRfcMessageId: string;
}): Promise<A9BSendResult> {
  if (!input.row.claimToken || !input.row.reconciliationRef) {
    return unknownManual(input.row);
  }
  return runQueryTransaction(input.query, async (tx) => {
    const updated = await tx<Parameters<typeof asEmailOutboxRow>[0]>(CAS_UNKNOWN_TO_SENT_SQL, [
      input.row.id,
      input.row.claimToken,
      input.row.reconciliationRef,
      input.now.toISOString(),
      JSON.stringify({
        confirmedSent: true,
        proofReference: input.providerMessageId || input.row.reconciliationRef,
        platformSendAccepted: true,
        inboxDeliveryProven: false,
      }),
      input.providerMessageId,
      input.deliveredRfcMessageId,
    ]);
    const stored = updated[0] ? asEmailOutboxRow(updated[0]) : await readA9BRow(tx, input.row.id);
    if (!stored || stored.status !== "sent") return unknownManual(stored ?? input.row);
    return {
      ok: true,
      sent: true,
      productionSent: true,
      blocked: false,
      status: "sent",
      reason: "",
      attempts: runScopedRealSendAttempts,
      messageId: stored.smtpMessageId,
      row: stored,
    };
  });
}

export async function reconcileUnknownOutbox(input: {
  query: Query;
  outboxId: string;
  scope: A9BScope;
  proof?: A9BSentMailProof;
  gmail?: GmailReconcileClient;
  env?: Record<string, string | undefined>;
  now?: Date;
}): Promise<A9BSendResult> {
  const env = input.env ?? process.env;
  const now = input.now ?? new Date();
  if (!(await requireA9B2Schema(input.query))) return emptyResult("schema_067_required", "blocked");
  const current = await readA9BRow(input.query, input.outboxId);
  if (!current) return emptyResult("missing", "missing");
  const scopeError = assertA9BRowScope(current, input.scope);
  if (scopeError) return emptyResult(scopeError, current.status);
  if (current.status !== "unknown") return emptyResult("not_unknown", current.status);

  const gmailTransport = current.transport === "gmail_api_https" || Boolean(input.gmail);
  if (gmailTransport) {
    if (!invoiceA9BGmailUnknownReconcileEnabled(env) || !input.gmail) {
      return unknownManual(current);
    }
    const mode = configuredGmailReconcileMode(env);
    const scope = configuredGmailOauthScope(env);
    const mailbox = configuredGmailMailbox(env);
    if (!mode || !scope || !mailbox) return unknownManual(current);
    const scanned = await reconcileGmailSentByOutboxRef({
      client: input.gmail,
      mode,
      scope,
      target: {
        reconciliationRef: current.reconciliationRef,
        from: payloadString(current.payload, "from") || a9bCompanyFromHeader(current.business),
        to: payloadString(current.payload, "recipient"),
        subject: payloadString(current.payload, "subject"),
        claimedAt: current.claimedAt ?? current.updatedAt,
        mailbox,
      },
    });
    if (!scanned.ok) return unknownManual(current);
    return casUnknownToSent({
      query: input.query,
      row: current,
      now,
      providerMessageId: scanned.providerMessageId,
      deliveredRfcMessageId: scanned.deliveredRfcMessageId,
    });
  }

  const messageId = current.smtpMessageId.trim();
  if (!messageId || !input.proof) return unknownManual(current, messageId ? "manual_reconcile_required" : "message_id_required");
  const found = await input.proof.findByMessageId(messageId);
  if (!found || found.messageId.trim() !== messageId) return unknownManual(current);
  return casUnknownToSent({
    query: input.query,
    row: current,
    now,
    providerMessageId: current.providerMessageId,
    deliveredRfcMessageId: "",
  });
}

export async function inspectStrandedA9BSending(input: {
  query: Query;
  outboxId: string;
  scope: A9BScope;
}): Promise<A9BSendResult> {
  if (!(await requireA9B2Schema(input.query))) return emptyResult("schema_067_required", "blocked");
  const current = await readA9BRow(input.query, input.outboxId);
  if (!current) return emptyResult("missing", "missing");
  const scopeError = assertA9BRowScope(current, input.scope);
  if (scopeError) return emptyResult(scopeError, current.status);
  if (current.status !== "sending") return emptyResult("not_sending", current.status);
  return {
    ok: false,
    sent: false,
    productionSent: false,
    blocked: true,
    status: "sending",
    reason: "stranded_sending",
    attempts: runScopedRealSendAttempts,
    messageId: current.smtpMessageId,
    row: current,
  };
}

export async function authorizeA9BResend(input: {
  query: Query;
  business: InvoiceBusiness;
  invoiceId: string;
  invoiceNumber: string;
  revisionKey: string;
  authorizedBy: string;
  reason: string;
  approvedLiveRevisionId: string;
  approvedTaxPdfSha256: string;
  approvedCompanionPdfSha256: string;
  approvedRecipient: string;
}): Promise<{ ok: boolean; reason: string }> {
  if (!(await requireA9B2Schema(input.query))) return { ok: false, reason: "schema_067_required" };
  const revisionKey = input.revisionKey.trim();
  const authorizedBy = input.authorizedBy.trim();
  const reason = input.reason.trim();
  const approvedLiveRevisionId = input.approvedLiveRevisionId.trim();
  const approvedTaxPdfSha256 = input.approvedTaxPdfSha256.trim();
  const approvedCompanionPdfSha256 = input.approvedCompanionPdfSha256.trim();
  const approvedRecipient = input.approvedRecipient.trim().toLowerCase();
  if (!revisionKey || !authorizedBy) return { ok: false, reason: "revision_authorization_required" };
  if (!reason) return { ok: false, reason: "revision_reason_required" };
  if (!approvedLiveRevisionId || !approvedTaxPdfSha256 || !approvedRecipient) {
    return { ok: false, reason: "revision_binding_required" };
  }
  const logicalSendKey = a9bLogicalSendKey({
    business: input.business,
    invoiceId: input.invoiceId,
    invoiceNumber: input.invoiceNumber,
  });
  const inserted = await input.query<{ id: string }>(INSERT_REVISION_AUTH_SQL, [
    DEFAULT_ORG_ID,
    input.business,
    logicalSendKey,
    revisionKey,
    approvedLiveRevisionId,
    approvedTaxPdfSha256,
    approvedCompanionPdfSha256,
    approvedRecipient,
    authorizedBy,
    reason,
  ]);
  if (!inserted[0]) return { ok: false, reason: "revision_already_authorized" };
  return { ok: true, reason: "" };
}

export function wrapA9BHardLockedTransport(
  inner: A9BMailTransport,
  env: Record<string, string | undefined> = process.env,
): A9BMailTransport {
  return {
    kind: inner.kind,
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
