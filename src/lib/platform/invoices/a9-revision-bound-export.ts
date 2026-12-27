import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { deriveMoney } from "@/lib/platform/invoices/tokens";
import { centsToDollarString, dollarsToCents } from "@/lib/platform/service-catalogue/money";
import {
  a9MetadataFingerprint,
  createA9CachedLiveRevisionReader,
  snapshotFromA9Metadata,
  type A9ReadOnlyDocsAdapter,
} from "@/lib/platform/invoices/a9-live-docs-reader";
import {
  assertA9ContentMatchesConfirmation,
  extractA9PdfText,
  normalizeA9ExtractedText,
} from "@/lib/platform/invoices/a9-document-content";
import {
  rejectA9CallerRegistryOverride,
  resolveA9TrustedCopy,
} from "@/lib/platform/invoices/a9-v4-copy-registry";
import { readTrustedLiveRevision } from "@/lib/platform/invoices/native-v4-export-registry";
import {
  assertIndependentCompanionSource,
  resolveA9CompanionSource,
} from "@/lib/platform/invoices/a9-companion-source";
import {
  issueA9TrustedRevisionBoundExport,
  type A9TrustedRevisionBoundExport,
} from "@/lib/platform/invoices/a9-trusted-artifact";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

export type A9EditorConfirmation = {
  business: InvoiceBusiness;
  invoiceNumber: string;
  amountExGstCents: number;
  amountIncGstCents: number;
  liveRevisionId: string;
  pdfSha256: string;
  companionSha256: string;
};

export type A9RevisionBoundExport = {
  liveRevisionId: string;
  version: string;
  modifiedTime: string;
  pdfSha256: string;
  companionSha256: string;
  business: InvoiceBusiness;
  kind: InvoiceKind;
  invoiceNumber: string;
  amountExGstCents: number;
  amountIncGstCents: number;
  docId: string;
  parentFolderId: string;
  taxInvoicePdf: Uint8Array;
  companionPdf: Uint8Array;
  pdfBytes: Uint8Array;
  companionSource: string;
  artifactProvenance: "live_export" | "test_fixture";
};

function confirmationCents(confirmation: A9EditorConfirmation): { ex: number; inc: number } {
  if (!Number.isInteger(confirmation.amountExGstCents) || !Number.isInteger(confirmation.amountIncGstCents)) {
    throw new Error("Editor confirmation amounts must be integer cents.");
  }
  const money = deriveMoney(centsToDollarString(confirmation.amountExGstCents));
  if (!money) throw new Error("Editor confirmation amount could not be verified.");
  const ex = dollarsToCents(money.ex);
  const inc = dollarsToCents(money.inc);
  if (ex !== confirmation.amountExGstCents || inc !== confirmation.amountIncGstCents) {
    throw new Error("Editor confirmation amounts do not match the verified invoice total.");
  }
  return { ex, inc };
}

function requirePin(value: string | undefined, label: string): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed) throw new Error(`${label} is required.`);
  return trimmed;
}

/**
 * Pre-export and post-export revision binding using native Docs revisionId
 * plus Drive version/modifiedTime/parents/shared/mimeType. Content extracted
 * from the document and PDF must match the trusted confirmation snapshot.
 */
export async function exportA9RevisionBoundPdf(input: {
  adapter: A9ReadOnlyDocsAdapter;
  business: InvoiceBusiness;
  kind: InvoiceKind;
  confirmation: A9EditorConfirmation;
  expectedRevisionId?: string;
  expectedPdfSha256?: string;
  companionSource?: string;
} & Record<string, unknown>): Promise<A9TrustedRevisionBoundExport> {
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
  if (input.confirmation.business !== trusted.business) {
    throw new Error("Editor confirmation business does not match the trusted registry.");
  }
  const amounts = confirmationCents(input.confirmation);
  const invoiceNumber = input.confirmation.invoiceNumber.trim();
  if (!invoiceNumber) throw new Error("Editor confirmation invoice number is required.");
  const expectedRevisionId = requirePin(input.expectedRevisionId ?? input.confirmation.liveRevisionId, "Pinned revision");
  const expectedPdfSha256 = requirePin(input.expectedPdfSha256 ?? input.confirmation.pdfSha256, "Pinned PDF SHA-256");
  const expectedCompanionSha256 = requirePin(input.confirmation.companionSha256, "Pinned companion SHA-256");

  const pre = await input.adapter.readMetadata({ business: trusted.business, kind: trusted.kind });
  if (pre.docId !== trusted.docId || pre.business !== trusted.business || pre.kind !== trusted.kind) {
    throw new Error("Pre-export metadata does not match the trusted registry.");
  }
  if (pre.revisionId !== expectedRevisionId) {
    throw new Error("Pinned revision does not match the live pre-export revision.");
  }

  const companion = resolveA9CompanionSource(trusted.business, trusted.kind);
  if (input.companionSource && input.companionSource.trim() !== companion.sourceId) {
    throw new Error("Caller-supplied companion source is rejected.");
  }
  assertIndependentCompanionSource(companion.sourceId, trusted.docId);
  const taxInvoicePdf = await input.adapter.exportPdf({ business: trusted.business, kind: trusted.kind });
  const companionPdf = await input.adapter.exportCompanionPdf({
    business: trusted.business,
    kind: trusted.kind,
    companionSource: companion.sourceId,
  });
  const post = await input.adapter.readMetadata({ business: trusted.business, kind: trusted.kind });
  if (a9MetadataFingerprint(pre) !== a9MetadataFingerprint(post)) {
    throw new Error("Live revision changed between pre-export and post-export reads.");
  }
  if (post.docId !== trusted.docId || post.parentFolderId !== trusted.parentFolderId) {
    throw new Error("Post-export metadata does not match the trusted registry.");
  }

  const pdfSha256 = sha256PdfBytes(taxInvoicePdf);
  const companionSha256 = sha256PdfBytes(companionPdf);
  if (pdfSha256 !== expectedPdfSha256) {
    throw new Error("Exported PDF SHA-256 does not match the editor confirmation.");
  }
  if (companionSha256 !== expectedCompanionSha256) {
    throw new Error("Companion PDF SHA-256 does not match the editor confirmation.");
  }
  if (pdfSha256 === companionSha256) {
    throw new Error("Tax Invoice and companion PDF hashes must be distinct.");
  }
  if (Buffer.from(taxInvoicePdf).equals(Buffer.from(companionPdf))) {
    throw new Error("Companion PDF content cannot equal Tax Invoice content.");
  }

  if (normalizeA9ExtractedText(pre.documentText) !== normalizeA9ExtractedText(post.documentText)) {
    throw new Error("Live document text changed between pre-export and post-export reads.");
  }
  const pdfText = await extractA9PdfText(taxInvoicePdf);
  for (const documentText of [pre.documentText, post.documentText]) {
    assertA9ContentMatchesConfirmation({
      documentText,
      pdfText,
      business: trusted.business,
      kind: trusted.kind,
      invoiceNumber,
      amountExGstCents: amounts.ex,
      amountIncGstCents: amounts.inc,
    });
  }

  const snapshot = snapshotFromA9Metadata(post);
  readTrustedLiveRevision(createA9CachedLiveRevisionReader([snapshot]), {
    docId: trusted.docId,
    business: trusted.business,
    kind: trusted.kind,
    liveRevisionId: pre.revisionId,
  });

  return issueA9TrustedRevisionBoundExport({
    liveRevisionId: pre.revisionId,
    version: pre.version,
    modifiedTime: pre.modifiedTime,
    pdfSha256,
    companionSha256,
    business: trusted.business,
    kind: trusted.kind,
    invoiceNumber,
    amountExGstCents: amounts.ex,
    amountIncGstCents: amounts.inc,
    docId: trusted.docId,
    parentFolderId: trusted.parentFolderId,
    taxInvoicePdf,
    companionPdf,
    pdfBytes: taxInvoicePdf,
    companionSource: companion.sourceId,
    artifactProvenance: "live_export",
  });
}
