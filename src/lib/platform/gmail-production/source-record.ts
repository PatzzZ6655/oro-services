import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import { invoiceSendState } from "@/lib/platform/billing/invoice-doc";
import { assertInvoiceSendAllowed } from "@/lib/platform/invoices/invoice-send-guard";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";
import { createPostgresDurableAttachmentStore, readVerifiedDualAttachments } from "@/lib/platform/gmail-production/attachment-store";
import { resolveRootInvoiceId } from "@/lib/platform/gmail-production/family-key";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { bodySha256 } from "@/lib/platform/gmail-production/mime";
import {
  invoiceGmailProductionCustomerSendEnabled,
  invoiceGmailProductionSyntheticProbeEnabled,
  isPatPrivateTestInbox,
} from "@/lib/platform/gmail-production/flags";
import type { AuthoritativeInvoiceIdentity } from "@/lib/platform/gmail-production/auth";
import { flagTrue, isSyntheticSendRecord, STAGE2_PROBE_RECIPIENT } from "@/lib/platform/invoices/synthetic-isolation";
import { assertSyntheticInvoiceSendAllowed } from "@/lib/platform/gmail-production/synthetic-guard";

export type AuthoritativeInvoiceSource = AuthoritativeInvoiceIdentity & {
  jobId: string;
  isSynthetic: boolean;
  inactive: boolean;
  alreadySent: boolean;
  recipient: string;
  fromHeader: string;
  subject: string;
  bodyText: string;
  taxPdf: Buffer;
  companionPdf: Buffer;
  taxSha256: string;
  companionSha256: string;
  sendMode: "synthetic_probe" | "customer";
};

export function sourceStoreKey(invoiceId: string): string {
  return `source:${invoiceId}`;
}

export async function publishAuthoritativeInvoicePdfs(input: {
  query: Query;
  business: Business;
  invoiceId: string;
  invoiceNumber: string;
  liveVersion: string;
  taxPdf: Uint8Array;
  companionPdf: Uint8Array;
}): Promise<{ ok: true; taxSha256: string; companionSha256: string } | { ok: false; reason: string }> {
  const tax = Buffer.from(input.taxPdf);
  const companion = Buffer.from(input.companionPdf);
  const taxSha256 = sha256PdfBytes(tax);
  const companionSha256 = sha256PdfBytes(companion);
  if (tax.byteLength < 4 || companion.byteLength < 4 || taxSha256 === companionSha256) {
    return { ok: false, reason: "authoritative_pdf_missing" };
  }
  try {
    await runQueryTransaction(input.query, async (tx) => {
      const store = createPostgresDurableAttachmentStore(tx);
      await store.put({
        business: input.business,
        storeKey: sourceStoreKey(input.invoiceId),
        kind: "tax_invoice",
        filename: `${input.invoiceNumber}_Tax-Invoice.pdf`,
        contentType: "application/pdf",
        content: tax,
        byteSize: tax.byteLength,
        sha256: taxSha256,
      });
      await store.put({
        business: input.business,
        storeKey: sourceStoreKey(input.invoiceId),
        kind: "companion",
        filename: `${input.invoiceNumber}_Work-Summary.pdf`,
        contentType: "application/pdf",
        content: companion,
        byteSize: companion.byteLength,
        sha256: companionSha256,
      });
      await tx(
        `INSERT INTO platform.invoice_published_pdf (
           invoice_id, business, invoice_number, live_version, tax_pdf_sha256, companion_pdf_sha256, published_at
         ) VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (invoice_id) DO UPDATE
           SET business = EXCLUDED.business,
               invoice_number = EXCLUDED.invoice_number,
               live_version = EXCLUDED.live_version,
               tax_pdf_sha256 = EXCLUDED.tax_pdf_sha256,
               companion_pdf_sha256 = EXCLUDED.companion_pdf_sha256,
               published_at = now()`,
        [input.invoiceId, input.business, input.invoiceNumber, input.liveVersion, taxSha256, companionSha256],
      );
    });
    return { ok: true, taxSha256, companionSha256 };
  } catch {
    return { ok: false, reason: "publish_failed" };
  }
}

export async function loadAuthoritativeInvoiceRecord(input: {
  query: Query;
  jobId: string;
  invoiceNumber: string;
}): Promise<{
  ok: true;
  record: AuthoritativeInvoiceIdentity & { jobId: string; isSynthetic: boolean; inactive: boolean; alreadySent: boolean; revision: number; supersedesId: string };
} | { ok: false; reason: string }> {
  let rows: {
    id: string;
    business: string;
    job_id: string;
    number: string | null;
    note: string | null;
    revision: number | string | null;
    is_test: boolean | null;
    supersedes_id: string | null;
  }[];
  try {
    rows = await input.query(
      `SELECT id::text AS id, business, job_id, number, note, revision, is_test, supersedes_id::text AS supersedes_id
         FROM platform.billing_docs
        WHERE replace(job_id, '-', '') = replace($1, '-', '')
          AND kind = 'invoice'
          AND ($2 = '' OR number = $2 OR note = $2)`,
      [input.jobId, input.invoiceNumber.trim()],
    );
  } catch {
    return { ok: false, reason: "invoice_lookup_failed" };
  }
  if (rows.length !== 1) return { ok: false, reason: rows.length === 0 ? "invoice_record_required" : "ambiguous_invoice_lookup" };
  const row = rows[0]!;
  if (row.business !== "emoro" && row.business !== "emporo") return { ok: false, reason: "brand_mismatch" };
  const invoiceNumber = (row.number ?? "").trim() || (row.note ?? "").trim() || input.invoiceNumber.trim();
  let invoice: { notion_id: string; business: string; inactive: unknown }[];
  try {
    invoice = await input.query(
      `SELECT notion_id, business, inactive FROM platform.invoices WHERE invoice_number = $1`,
      [invoiceNumber],
    );
  } catch {
    return { ok: false, reason: "invoice_lookup_failed" };
  }
  if (invoice.length !== 1) return { ok: false, reason: invoice.length === 0 ? "missing_row" : "ambiguous_invoice_lookup" };
  if (invoice[0]!.business !== row.business) return { ok: false, reason: "cross_brand_rejected" };
  let sent: { id: string; sent: boolean } | null;
  try {
    sent = await invoiceSendState({ query: input.query, jobId: input.jobId, number: invoiceNumber });
  } catch {
    return { ok: false, reason: "history_uncertain" };
  }
  const root = await resolveRootInvoiceId(input.query, row.id);
  if (!root.ok) return root;
  return {
    ok: true,
    record: {
      orgId: DEFAULT_ORG_ID,
      business: row.business,
      invoiceId: row.id,
      invoiceNumber,
      notionId: invoice[0]!.notion_id,
      rootInvoiceId: root.rootInvoiceId,
      liveVersion: String(Number(row.revision) || 1),
      jobId: row.job_id,
      isSynthetic: isSyntheticSendRecord({
        isTest: row.is_test,
        inactive: invoice[0]!.inactive,
        invoiceNumber,
        jobId: row.job_id,
        notionId: invoice[0]!.notion_id,
        business: row.business,
        orgId: DEFAULT_ORG_ID,
      }),
      inactive: flagTrue(invoice[0]!.inactive),
      alreadySent: sent?.sent === true,
      revision: Number(row.revision) || 1,
      supersedesId: row.supersedes_id ?? "",
    },
  };
}

export async function loadAuthoritativeInvoiceSource(input: {
  query: Query;
  jobId: string;
  invoiceNumber: string;
  env?: Record<string, string | undefined>;
  pmEmail?: string;
  allowStage1MockSynthetic?: boolean;
}): Promise<{ ok: true; source: AuthoritativeInvoiceSource } | { ok: false; reason: string }> {
  const env = input.env ?? process.env;
  const loaded = await loadAuthoritativeInvoiceRecord(input);
  if (!loaded.ok) return loaded;
  const syntheticRequired = invoiceGmailProductionSyntheticProbeEnabled(env) || !invoiceGmailProductionCustomerSendEnabled(env);
  const stage1Mock = input.allowStage1MockSynthetic === true && loaded.record.inactive && loaded.record.invoiceNumber.startsWith("TEST_INV_S");
  if (syntheticRequired) {
    if (!invoiceGmailProductionSyntheticProbeEnabled(env)) return { ok: false, reason: "synthetic_probe_off" };
    if (loaded.record.isSynthetic !== true && !stage1Mock) return { ok: false, reason: "synthetic_record_required" };
  }
  const guard = syntheticRequired
    ? await assertSyntheticInvoiceSendAllowed(input.query, {
      notionId: loaded.record.notionId,
      business: loaded.record.business,
      invoiceNumber: loaded.record.invoiceNumber,
      invoiceId: loaded.record.invoiceId,
      jobId: loaded.record.jobId,
      isTest: loaded.record.isSynthetic || stage1Mock,
      inactive: loaded.record.inactive,
      allowStage1MockSynthetic: input.allowStage1MockSynthetic === true,
    })
    : await assertInvoiceSendAllowed(input.query, {
      notionId: loaded.record.notionId,
      business: loaded.record.business,
      invoiceNumber: loaded.record.invoiceNumber,
    });
  if (!guard.ok) return { ok: false, reason: guard.reason };
  if (loaded.record.revision !== guard.lifecycleVersion) {
    return { ok: false, reason: "version_mismatch" };
  }
  let published: { live_version: string; tax_pdf_sha256: string; companion_pdf_sha256: string };
  let verified: Awaited<ReturnType<typeof readVerifiedDualAttachments>>;
  try {
    const bound = await runQueryTransaction(input.query, async (tx) => {
      const lifecycle = await tx<{ lifecycle_version: number | string }>(
        `SELECT lifecycle_version FROM platform.invoice_lifecycle_review WHERE notion_id = $1 FOR UPDATE`,
        [loaded.record.notionId],
      );
      if (lifecycle.length !== 1 || Number(lifecycle[0]!.lifecycle_version) !== guard.lifecycleVersion) {
        throw new Error("version_mismatch");
      }
      const rows = await tx<{ live_version: string; tax_pdf_sha256: string; companion_pdf_sha256: string }>(
        `SELECT live_version, tax_pdf_sha256, companion_pdf_sha256
           FROM platform.invoice_published_pdf
          WHERE invoice_id = $1 AND business = $2
          FOR UPDATE`,
        [loaded.record.invoiceId, loaded.record.business],
      );
      if (rows.length !== 1) throw new Error("authoritative_pdf_missing");
      if (rows[0]!.live_version !== String(guard.lifecycleVersion)) throw new Error("version_mismatch");
      const store = createPostgresDurableAttachmentStore(tx);
      const attachments = await readVerifiedDualAttachments({
        store,
        business: loaded.record.business,
        storeKey: sourceStoreKey(loaded.record.invoiceId),
        taxSha256: rows[0]!.tax_pdf_sha256,
        companionSha256: rows[0]!.companion_pdf_sha256,
      });
      if (!attachments.ok) throw new Error(attachments.reason);
      return { published: rows[0]!, verified: attachments };
    });
    published = bound.published;
    verified = bound.verified;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "published_pdf_lookup_failed";
    return { ok: false, reason };
  }
  if (!verified.ok) return verified;

  if (syntheticRequired) {
    const probe = STAGE2_PROBE_RECIPIENT;
    if (!isPatPrivateTestInbox(probe)) return { ok: false, reason: "synthetic_recipient_required" };
    const subject = `[SYNTHETIC PROBE] Tax Invoice ${loaded.record.invoiceNumber}`;
    const bodyText = `Synthetic supervised production probe for ${loaded.record.invoiceNumber}.`;
    return {
      ok: true,
      source: {
        ...loaded.record,
        liveVersion: String(guard.lifecycleVersion),
        recipient: probe,
        fromHeader: productionSendAs(loaded.record.business).header,
        subject,
        bodyText,
        taxPdf: verified.tax.content,
        companionPdf: verified.companion.content,
        taxSha256: published.tax_pdf_sha256,
        companionSha256: published.companion_pdf_sha256,
        sendMode: "synthetic_probe",
      },
    };
  }
  if (!invoiceGmailProductionCustomerSendEnabled(env)) return { ok: false, reason: "customer_send_off" };
  return { ok: false, reason: "customer_send_off" };
}

export async function invoiceHasBlockingSendHistory(input: {
  query: Query;
  jobId: string;
  invoiceId: string;
  invoiceNumber: string;
}): Promise<{ blocked: boolean; reason: string }> {
  try {
    const matches = await input.query<{ id: string }>(
      `SELECT id::text AS id FROM platform.billing_docs
        WHERE replace(job_id, '-', '') = replace($1, '-', '')
          AND kind = 'invoice'
          AND ($2 = '' OR number = $2 OR note = $2)`,
      [input.jobId, input.invoiceNumber],
    );
    if (matches.length !== 1) return { blocked: true, reason: matches.length === 0 ? "history_missing" : "history_ambiguous" };
    const sent = await invoiceSendState({ query: input.query, jobId: input.jobId, number: input.invoiceNumber });
    if (!sent) return { blocked: true, reason: "history_missing" };
    if (sent.sent) return { blocked: true, reason: "legacy_already_sent" };
    const outbox = await input.query<{ status: string }>(
      `SELECT status FROM platform.email_outbox
        WHERE invoice_id = $1 AND status IN ('sending', 'sent', 'unknown')
        LIMIT 1`,
      [input.invoiceId],
    );
    if (outbox[0]) return { blocked: true, reason: `historical_${outbox[0].status}` };
    const invoice = await input.query<{ delivery_status: string | null }>(
      `SELECT delivery_status FROM platform.invoices WHERE invoice_number = $1`,
      [input.invoiceNumber],
    );
    if (invoice.length !== 1) return { blocked: true, reason: "history_uncertain" };
    const delivery = (invoice[0]?.delivery_status ?? "").trim();
    if (delivery === "sent" || delivery === "delivery_unknown") {
      return { blocked: true, reason: `historical_${delivery}` };
    }
    return { blocked: false, reason: "" };
  } catch {
    return { blocked: true, reason: "history_query_failed" };
  }
}

export { bodySha256 };
export type { Business };
