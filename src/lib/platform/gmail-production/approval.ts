import type { Query } from "@/lib/jobs/queries";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";
import { invoiceFamilyKey } from "@/lib/platform/gmail-production/family-key";
import { detectStage1SchemaReady } from "@/lib/platform/gmail-production/schema-ready";
import { assertProductionSendAs } from "@/lib/platform/gmail-production/send-as";

export type InvoiceSendApproval = {
  id: string;
  orgId: string;
  business: string;
  familyKey: string;
  invoiceId: string;
  invoiceNumber: string;
  invoiceVersion: string;
  revisionKey: string;
  taxPdfSha256: string;
  companionPdfSha256: string;
  fromHeader: string;
  toHeader: string;
  ccHeader: string;
  bccHeader: string;
  subject: string;
  bodySha256: string;
  expiresAt: string;
  revokedAt: string | null;
  consumedAt: string | null;
  consumedBy: string | null;
  authorizedBy: string;
  bodyText: string;
  sendMode: "synthetic_probe" | "customer";
  notionId: string;
  rootInvoiceId: string;
};

const SELECT_APPROVAL_SQL = `
SELECT id::text AS id, org_id, business, family_key, invoice_id, invoice_number, invoice_version, revision_key,
       tax_pdf_sha256, companion_pdf_sha256, from_header, to_header, cc_header, bcc_header, subject, body_sha256,
       expires_at, revoked_at, consumed_at, consumed_by, authorized_by, body_text, send_mode, notion_id, root_invoice_id
  FROM platform.invoice_send_approval
 WHERE id = $1::uuid
 FOR UPDATE
`.trim();

function stamp(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function asApproval(row: {
  id: string;
  org_id: string;
  business: string;
  family_key: string;
  invoice_id: string;
  invoice_number: string;
  invoice_version: string;
  revision_key: string;
  tax_pdf_sha256: string;
  companion_pdf_sha256: string;
  from_header: string;
  to_header: string;
  cc_header: string;
  bcc_header: string;
  subject: string;
  body_sha256: string;
  expires_at: string | Date;
  revoked_at: string | Date | null;
  consumed_at: string | Date | null;
  consumed_by: string | null;
  authorized_by: string;
  body_text?: string | null;
  send_mode?: string | null;
  notion_id?: string | null;
  root_invoice_id?: string | null;
}): InvoiceSendApproval {
  return {
    id: row.id,
    orgId: row.org_id,
    business: row.business,
    familyKey: row.family_key,
    invoiceId: row.invoice_id,
    invoiceNumber: row.invoice_number,
    invoiceVersion: row.invoice_version,
    revisionKey: row.revision_key,
    taxPdfSha256: row.tax_pdf_sha256,
    companionPdfSha256: row.companion_pdf_sha256,
    fromHeader: row.from_header,
    toHeader: row.to_header,
    ccHeader: row.cc_header,
    bccHeader: row.bcc_header,
    subject: row.subject,
    bodySha256: row.body_sha256,
    expiresAt: stamp(row.expires_at) ?? "",
    revokedAt: stamp(row.revoked_at),
    consumedAt: stamp(row.consumed_at),
    consumedBy: row.consumed_by,
    authorizedBy: row.authorized_by,
    bodyText: row.body_text ?? "",
    sendMode: row.send_mode === "customer" ? "customer" : "synthetic_probe",
    notionId: row.notion_id ?? "",
    rootInvoiceId: row.root_invoice_id ?? "",
  };
}

export async function createInvoiceSendApproval(input: {
  query: Query;
  orgId?: string;
  business: string;
  invoiceId: string;
  invoiceNumber: string;
  invoiceVersion: string;
  revisionKey?: string;
  taxPdfSha256: string;
  companionPdfSha256: string;
  fromHeader: string;
  toHeader: string;
  ccHeader?: string;
  bccHeader?: string;
  subject: string;
  bodySha256: string;
  expiresAt: Date;
  authorizedBy: string;
  bodyText?: string;
  sendMode?: "synthetic_probe" | "customer";
  notionId?: string;
  rootInvoiceId?: string;
  parentInvoiceId?: string;
}): Promise<{ ok: true; approval: InvoiceSendApproval } | { ok: false; reason: string }> {
  if (!(await detectStage1SchemaReady(input.query))) return { ok: false, reason: "schema_068_required" };
  const sendAs = assertProductionSendAs({ orgId: input.orgId, business: input.business, fromHeader: input.fromHeader });
  if (!sendAs.ok) return sendAs;
  if (!input.authorizedBy.trim()) return { ok: false, reason: "actor_required" };
  if (!input.toHeader.includes("@")) return { ok: false, reason: "recipient_required" };
  const familyKey = invoiceFamilyKey({
    orgId: input.orgId,
    business: input.business,
    invoiceId: input.invoiceId,
    invoiceNumber: input.invoiceNumber,
    revisionKey: input.revisionKey,
    rootInvoiceId: input.rootInvoiceId,
    parentInvoiceId: input.parentInvoiceId,
  });
  try {
    const inserted = await input.query<Parameters<typeof asApproval>[0]>(
      `INSERT INTO platform.invoice_send_approval (
         org_id, business, family_key, invoice_id, invoice_number, invoice_version, revision_key,
         tax_pdf_sha256, companion_pdf_sha256, from_header, to_header, cc_header, bcc_header,
         subject, body_sha256, expires_at, authorized_by, body_text, send_mode, notion_id, root_invoice_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
       RETURNING id::text AS id, org_id, business, family_key, invoice_id, invoice_number, invoice_version, revision_key,
                 tax_pdf_sha256, companion_pdf_sha256, from_header, to_header, cc_header, bcc_header, subject, body_sha256,
                 expires_at, revoked_at, consumed_at, consumed_by, authorized_by, body_text, send_mode, notion_id, root_invoice_id`,
      [
        (input.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID,
        input.business,
        familyKey,
        input.invoiceId,
        input.invoiceNumber,
        input.invoiceVersion,
        (input.revisionKey ?? "").trim(),
        input.taxPdfSha256,
        input.companionPdfSha256,
        sendAs.header,
        input.toHeader.trim().toLowerCase(),
        (input.ccHeader ?? "").trim().toLowerCase(),
        (input.bccHeader ?? "").trim().toLowerCase(),
        input.subject.trim(),
        input.bodySha256,
        input.expiresAt.toISOString(),
        input.authorizedBy.trim().toLowerCase(),
        input.bodyText ?? "",
        input.sendMode ?? "synthetic_probe",
        input.notionId ?? "",
        (input.rootInvoiceId ?? input.invoiceId).trim(),
      ],
    );
    if (!inserted[0]) return { ok: false, reason: "approval_conflict" };
    return { ok: true, approval: asApproval(inserted[0]) };
  } catch {
    return { ok: false, reason: "approval_conflict" };
  }
}

export async function revokeInvoiceSendApproval(input: {
  query: Query;
  approvalId: string;
  now?: Date;
}): Promise<boolean> {
  const updated = await input.query<{ id: string }>(
    `UPDATE platform.invoice_send_approval
        SET revoked_at = $2
      WHERE id = $1::uuid AND revoked_at IS NULL
      RETURNING id::text AS id`,
    [input.approvalId, (input.now ?? new Date()).toISOString()],
  );
  return updated.length === 1;
}

export function approvalBindingMatches(approval: InvoiceSendApproval, expected: {
  taxPdfSha256: string;
  companionPdfSha256: string;
  fromHeader: string;
  toHeader: string;
  ccHeader: string;
  bccHeader: string;
  subject: string;
  bodySha256: string;
  invoiceVersion: string;
}): string | null {
  if (approval.taxPdfSha256 !== expected.taxPdfSha256) return "tax_pdf_hash_mismatch";
  if (approval.companionPdfSha256 !== expected.companionPdfSha256) return "companion_pdf_hash_mismatch";
  if (approval.fromHeader !== expected.fromHeader) return "from_mismatch";
  if (approval.toHeader !== expected.toHeader.trim().toLowerCase()) return "to_mismatch";
  if (approval.ccHeader !== expected.ccHeader.trim().toLowerCase()) return "cc_mismatch";
  if (approval.bccHeader !== expected.bccHeader.trim().toLowerCase()) return "bcc_mismatch";
  if (approval.subject !== expected.subject) return "subject_mismatch";
  if (approval.bodySha256 !== expected.bodySha256) return "body_hash_mismatch";
  if (approval.invoiceVersion !== expected.invoiceVersion) return "invoice_version_mismatch";
  return null;
}

export async function consumeInvoiceSendApproval(input: {
  query: Query;
  approvalId: string;
  consumedBy: string;
  now?: Date;
  expected: {
    taxPdfSha256: string;
    companionPdfSha256: string;
    fromHeader: string;
    toHeader: string;
    ccHeader: string;
    bccHeader: string;
    subject: string;
    bodySha256: string;
    invoiceVersion: string;
  };
}): Promise<{ ok: true; approval: InvoiceSendApproval } | { ok: false; reason: string }> {
  const now = input.now ?? new Date();
  try {
    const approval = await runQueryTransaction(input.query, async (tx) => {
      const rows = await tx<Parameters<typeof asApproval>[0]>(SELECT_APPROVAL_SQL, [input.approvalId]);
      const current = rows[0] ? asApproval(rows[0]) : null;
      if (!current) throw new Error("approval_missing");
      if (current.revokedAt) throw new Error("approval_revoked");
      if (current.consumedAt) throw new Error("approval_consumed");
      if (Date.parse(current.expiresAt) <= now.getTime()) throw new Error("approval_expired");
      const mismatch = approvalBindingMatches(current, input.expected);
      if (mismatch) throw new Error(mismatch);
      const consumed = await tx<Parameters<typeof asApproval>[0]>(
        `UPDATE platform.invoice_send_approval
            SET consumed_at = $2, consumed_by = $3
          WHERE id = $1::uuid AND consumed_at IS NULL AND revoked_at IS NULL
          RETURNING id::text AS id, org_id, business, family_key, invoice_id, invoice_number, invoice_version, revision_key,
                    tax_pdf_sha256, companion_pdf_sha256, from_header, to_header, cc_header, bcc_header, subject, body_sha256,
                    expires_at, revoked_at, consumed_at, consumed_by, authorized_by, body_text, send_mode, notion_id, root_invoice_id`,
        [input.approvalId, now.toISOString(), input.consumedBy],
      );
      if (!consumed[0]) throw new Error("approval_consumed");
      return asApproval(consumed[0]);
    });
    return { ok: true, approval };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "approval_consumed" };
  }
}

export async function readInvoiceSendApproval(query: Query, approvalId: string): Promise<InvoiceSendApproval | null> {
  const rows = await query<Parameters<typeof asApproval>[0]>(
    `SELECT id::text AS id, org_id, business, family_key, invoice_id, invoice_number, invoice_version, revision_key,
            tax_pdf_sha256, companion_pdf_sha256, from_header, to_header, cc_header, bcc_header, subject, body_sha256,
            expires_at, revoked_at, consumed_at, consumed_by, authorized_by, body_text, send_mode, notion_id, root_invoice_id
       FROM platform.invoice_send_approval
      WHERE id = $1::uuid`,
    [approvalId],
  );
  return rows[0] ? asApproval(rows[0]) : null;
}
