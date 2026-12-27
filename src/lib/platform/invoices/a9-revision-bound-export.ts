import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { deriveMoney } from "@/lib/platform/invoices/tokens";
import { dollarsToCents } from "@/lib/platform/service-catalogue/money";
import {
  createA9CachedLiveRevisionReader,
  snapshotFromA9Metadata,
  type A9ReadOnlyDocsAdapter,
} from "@/lib/platform/invoices/a9-live-docs-reader";
import {
  rejectA9CallerRegistryOverride,
  resolveA9TrustedCopy,
} from "@/lib/platform/invoices/a9-v4-copy-registry";
import { readTrustedLiveRevision } from "@/lib/platform/invoices/native-v4-export-registry";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

export type A9EditorConfirmation = {
  invoiceNumber: string;
  amountExGstCents: number;
  amountIncGstCents: number;
  liveRevisionId?: string;
  pdfSha256?: string;
};

export type A9RevisionBoundExport = {
  liveRevisionId: string;
  pdfSha256: string;
  business: InvoiceBusiness;
  kind: InvoiceKind;
  invoiceNumber: string;
  amountExGstCents: number;
  amountIncGstCents: number;
  docId: string;
  parentFolderId: string;
  pdfBytes: Uint8Array;
};

function confirmationCents(confirmation: A9EditorConfirmation): { ex: number; inc: number } {
  if (!Number.isInteger(confirmation.amountExGstCents) || !Number.isInteger(confirmation.amountIncGstCents)) {
    throw new Error("Editor confirmation amounts must be integer cents.");
  }
  const money = deriveMoney((confirmation.amountExGstCents / 100).toFixed(2));
  if (!money) throw new Error("Editor confirmation amount could not be verified.");
  const ex = dollarsToCents(money.ex);
  const inc = dollarsToCents(money.inc);
  if (ex !== confirmation.amountExGstCents || inc !== confirmation.amountIncGstCents) {
    throw new Error("Editor confirmation amounts do not match the verified invoice total.");
  }
  return { ex, inc };
}

/**
 * Pre-export and post-export revision binding. Fetch headRevisionId, export
 * PDF bytes, re-fetch headRevisionId, and fail closed on any drift.
 */
export async function exportA9RevisionBoundPdf(input: {
  adapter: A9ReadOnlyDocsAdapter;
  business: InvoiceBusiness;
  kind: InvoiceKind;
  confirmation: A9EditorConfirmation;
  expectedRevisionId?: string;
} & Record<string, unknown>): Promise<A9RevisionBoundExport> {
  rejectA9CallerRegistryOverride({
    docId: input.docId,
    documentId: input.documentId,
    parentFolderId: input.parentFolderId,
    registry: input.registry,
    mapping: input.mapping,
    revisionId: input.revisionId,
    liveRevisionId: input.liveRevisionId,
  });
  if (input.adapter.capability !== "read-only") {
    throw new Error("A9 export requires the read-only Docs adapter.");
  }
  const trusted = resolveA9TrustedCopy({ business: input.business, kind: input.kind });
  const amounts = confirmationCents(input.confirmation);
  const invoiceNumber = input.confirmation.invoiceNumber.trim();
  if (!invoiceNumber) throw new Error("Editor confirmation invoice number is required.");

  const pre = await input.adapter.readMetadata({ business: trusted.business, kind: trusted.kind });
  if (pre.docId !== trusted.docId || pre.business !== trusted.business || pre.kind !== trusted.kind) {
    throw new Error("Pre-export metadata does not match the trusted registry.");
  }
  const expected = (input.expectedRevisionId ?? input.confirmation.liveRevisionId ?? "").trim();
  if (expected && pre.headRevisionId !== expected) {
    throw new Error("Pinned revision does not match the live pre-export revision.");
  }

  const pdfBytes = await input.adapter.exportPdf({ business: trusted.business, kind: trusted.kind });
  const post = await input.adapter.readMetadata({ business: trusted.business, kind: trusted.kind });
  if (pre.headRevisionId !== post.headRevisionId) {
    throw new Error("Live revision changed between pre-export and post-export reads.");
  }
  if (post.docId !== trusted.docId || post.parentFolderId !== trusted.parentFolderId) {
    throw new Error("Post-export metadata does not match the trusted registry.");
  }

  const pdfSha256 = sha256PdfBytes(pdfBytes);
  if (input.confirmation.pdfSha256 && input.confirmation.pdfSha256 !== pdfSha256) {
    throw new Error("Exported PDF SHA-256 does not match the editor confirmation.");
  }
  if (input.confirmation.liveRevisionId && input.confirmation.liveRevisionId !== pre.headRevisionId) {
    throw new Error("Live revision does not match the editor confirmation.");
  }

  const snapshot = snapshotFromA9Metadata(post);
  readTrustedLiveRevision(createA9CachedLiveRevisionReader([snapshot]), {
    docId: trusted.docId,
    business: trusted.business,
    kind: trusted.kind,
    liveRevisionId: pre.headRevisionId,
  });

  return {
    liveRevisionId: pre.headRevisionId,
    pdfSha256,
    business: trusted.business,
    kind: trusted.kind,
    invoiceNumber,
    amountExGstCents: amounts.ex,
    amountIncGstCents: amounts.inc,
    docId: trusted.docId,
    parentFolderId: trusted.parentFolderId,
    pdfBytes,
  };
}
