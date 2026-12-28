import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import { invoiceSendState } from "@/lib/platform/billing/invoice-doc";
import { assertInvoiceSendAllowed } from "@/lib/platform/invoices/invoice-send-guard";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";
import { createPostgresDurableAttachmentStore, readVerifiedDualAttachments } from "@/lib/platform/gmail-production/attachment-store";
import { canonicalRootInvoiceId } from "@/lib/platform/gmail-production/family-key";
import { productionSendAs } from "@/lib/platform/gmail-production/send-as";
import { bodySha256 } from "@/lib/platform/gmail-production/mime";
import {
  invoiceGmailProductionCustomerSendEnabled,
  invoiceGmailProductionSyntheticProbeEnabled,
  isPatPrivateTestInbox,
} from "@/lib/platform/gmail-production/flags";
import type { AuthoritativeInvoiceIdentity } from "@/lib/platform/gmail-production/auth";

export type AuthoritativeInvoiceSource = AuthoritativeInvoiceIdentity & {
  jobId: string;
  isSynthetic: boolean;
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

function sourceStoreKey(invoiceId: string): string {
  return `source:${invoiceId}`;
}

export async function loadAuthoritativeInvoiceRecord(input: {
  query: Query;
  jobId: string;
  invoiceNumber: string;
}): Promise<{
  ok: true;
  record: AuthoritativeInvoiceIdentity & { jobId: string; isSynthetic: boolean; alreadySent: boolean; revision: number; supersedesId: string };
} | { ok: false; reason: string }> {
  const rows = await input.query<{
    id: string;
    business: string;
    job_id: string;
    number: string | null;
    note: string | null;
    revision: number | string | null;
    is_test: boolean | null;
    supersedes_id: string | null;
    sections: unknown;
  }>(
    `SELECT id::text AS id, business, job_id, number, note, revision, is_test, supersedes_id::text AS supersedes_id, sections
       FROM platform.billing_docs
      WHERE replace(job_id, '-', '') = replace($1, '-', '')
        AND kind = 'invoice'
        AND ($2 = '' OR number = $2 OR note = $2)
      ORDER BY created_at DESC
      LIMIT 1`,
    [input.jobId, input.invoiceNumber.trim()],
  );
  const row = rows[0];
  if (!row?.id) return { ok: false, reason: "invoice_record_required" };
  if (row.business !== "emoro" && row.business !== "emporo") return { ok: false, reason: "brand_mismatch" };
  const invoiceNumber = (row.number ?? "").trim() || (row.note ?? "").trim() || input.invoiceNumber.trim();
  const invoice = await input.query<{ notion_id: string; business: string }>(
    `SELECT notion_id, business FROM platform.invoices WHERE invoice_number = $1 LIMIT 2`,
    [invoiceNumber],
  );
  if (invoice.length !== 1) return { ok: false, reason: invoice.length === 0 ? "missing_row" : "duplicate_row" };
  if (invoice[0]!.business !== row.business) return { ok: false, reason: "cross_brand_rejected" };
  const sent = await invoiceSendState({ query: input.query, jobId: input.jobId, number: invoiceNumber }).catch(() => null);
  const rootInvoiceId = canonicalRootInvoiceId({
    invoiceId: row.id,
    parentInvoiceId: row.supersedes_id,
    rootInvoiceId: row.supersedes_id,
  });
  return {
    ok: true,
    record: {
      orgId: DEFAULT_ORG_ID,
      business: row.business,
      invoiceId: row.id,
      invoiceNumber,
      notionId: invoice[0]!.notion_id,
      rootInvoiceId,
      liveVersion: String(Number(row.revision) || 1),
      jobId: row.job_id,
      isSynthetic: row.is_test === true || /^TEST_INV_/i.test(invoiceNumber),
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
  subject: string;
  bodyText: string;
}): Promise<{ ok: true; source: AuthoritativeInvoiceSource } | { ok: false; reason: string }> {
  const env = input.env ?? process.env;
  const loaded = await loadAuthoritativeInvoiceRecord(input);
  if (!loaded.ok) return loaded;
  const guard = await assertInvoiceSendAllowed(input.query, {
    notionId: loaded.record.notionId,
    business: loaded.record.business,
    invoiceNumber: loaded.record.invoiceNumber,
  });
  if (!guard.ok) return { ok: false, reason: guard.reason };
  if (Number(loaded.record.liveVersion) !== guard.lifecycleVersion && loaded.record.revision !== guard.lifecycleVersion) {
    return { ok: false, reason: "version_mismatch" };
  }
  const store = createPostgresDurableAttachmentStore(input.query);
  const sourceKey = sourceStoreKey(loaded.record.invoiceId);
  const tax = await store.get({ business: loaded.record.business, storeKey: sourceKey, kind: "tax_invoice" }).catch(() => null);
  const companion = await store.get({ business: loaded.record.business, storeKey: sourceKey, kind: "companion" }).catch(() => null);
  if (!tax || !companion) return { ok: false, reason: "authoritative_pdf_missing" };
  const verified = await readVerifiedDualAttachments({
    store,
    business: loaded.record.business,
    storeKey: sourceKey,
    taxSha256: tax.sha256,
    companionSha256: companion.sha256,
  });
  if (!verified.ok) return verified;

  const syntheticMode = invoiceGmailProductionSyntheticProbeEnabled(env) || !invoiceGmailProductionCustomerSendEnabled(env);
  if (syntheticMode) {
    if (!loaded.record.isSynthetic) return { ok: false, reason: "synthetic_record_required" };
    const probe = "zhuyubskl@gmail.com";
    if (!isPatPrivateTestInbox(probe)) return { ok: false, reason: "synthetic_recipient_required" };
    return {
      ok: true,
      source: {
        ...loaded.record,
        liveVersion: String(guard.lifecycleVersion),
        recipient: probe,
        fromHeader: productionSendAs(loaded.record.business).header,
        subject: input.subject,
        bodyText: input.bodyText,
        taxPdf: verified.tax.content,
        companionPdf: verified.companion.content,
        taxSha256: sha256PdfBytes(verified.tax.content),
        companionSha256: sha256PdfBytes(verified.companion.content),
        sendMode: "synthetic_probe",
      },
    };
  }
  if (!invoiceGmailProductionCustomerSendEnabled(env)) return { ok: false, reason: "customer_send_off" };
  const pm = (input.pmEmail ?? "").trim().toLowerCase();
  if (!pm.includes("@") || isPatPrivateTestInbox(pm)) return { ok: false, reason: "customer_recipient_required" };
  return {
    ok: true,
    source: {
      ...loaded.record,
      liveVersion: String(guard.lifecycleVersion),
      recipient: pm,
      fromHeader: productionSendAs(loaded.record.business).header,
      subject: input.subject,
      bodyText: input.bodyText,
      taxPdf: verified.tax.content,
      companionPdf: verified.companion.content,
      taxSha256: sha256PdfBytes(verified.tax.content),
      companionSha256: sha256PdfBytes(verified.companion.content),
      sendMode: "customer",
    },
  };
}

export async function invoiceHasBlockingSendHistory(input: {
  query: Query;
  jobId: string;
  invoiceId: string;
  invoiceNumber: string;
}): Promise<{ blocked: boolean; reason: string }> {
  const sent = await invoiceSendState({ query: input.query, jobId: input.jobId, number: input.invoiceNumber }).catch(() => null);
  if (sent?.sent) return { blocked: true, reason: "legacy_already_sent" };
  const outbox = await input.query<{ status: string }>(
    `SELECT status FROM platform.email_outbox
      WHERE invoice_id = $1 AND status IN ('sending', 'sent', 'unknown')
      LIMIT 1`,
    [input.invoiceId],
  ).catch(() => []);
  if (outbox[0]) return { blocked: true, reason: `historical_${outbox[0].status}` };
  const invoice = await input.query<{ delivery_status: string | null }>(
    `SELECT delivery_status FROM platform.invoices WHERE invoice_number = $1 LIMIT 1`,
    [input.invoiceNumber],
  ).catch(() => []);
  const delivery = (invoice[0]?.delivery_status ?? "").trim();
  if (delivery === "sent" || delivery === "delivery_unknown") {
    return { blocked: true, reason: `historical_${delivery}` };
  }
  return { blocked: false, reason: "" };
}

export { sourceStoreKey, bodySha256 };
export type { Business };
