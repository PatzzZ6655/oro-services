import { createHash } from "node:crypto";
import { deriveMoney } from "@/lib/platform/invoices/tokens";
import {
  A8_ISOLATED_FOLDER_ID,
  nativeV4MappedCopyIds,
  type NativeV4WriteGate,
} from "@/lib/platform/invoices/native-v4-ids";
import {
  assertTrustedIsolatedExportRegistry,
  readTrustedLiveRevision,
  type IsolatedLiveRevisionReader,
  type TrustedIsolatedExportRegistry,
} from "@/lib/platform/invoices/native-v4-export-registry";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

export type IsolatedExportedPdfArtifact = {
  docId: string;
  revisionId: string;
  business: InvoiceBusiness;
  kind: InvoiceKind;
  invoiceNumber: string;
  amountExGst: string;
  gstAmount: string;
  totalIncGst: string;
  taxInvoicePdf: Uint8Array;
  taxInvoiceSha256: string;
  companionPdf: Uint8Array;
  companionSha256: string;
};

export function sha256PdfBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isPdf(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 5
    && bytes[0] === 0x25
    && bytes[1] === 0x50
    && bytes[2] === 0x44
    && bytes[3] === 0x46;
}

function normalizeAmount(value: string): string | null {
  const text = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  return `${whole}.${frac.padEnd(2, "0")}`;
}

/**
 * Trusted isolated exported-PDF adapter. Bytes, hashes, revision, brand, kind,
 * and parent folder must match the private export registry and live reader.
 * This module never generates a PDF.
 */
export function verifyIsolatedExportedPdf(
  artifact: IsolatedExportedPdfArtifact,
  gate: NativeV4WriteGate,
  input: {
    registry: TrustedIsolatedExportRegistry;
    liveReader: IsolatedLiveRevisionReader;
    liveRevisionId: string;
  },
): IsolatedExportedPdfArtifact {
  if (!gate) throw new Error("Exported PDF verification requires a mandatory write gate.");
  if (!input.registry || !input.liveReader) {
    throw new Error("Exported PDF verification requires the trusted private export registry.");
  }
  assertTrustedIsolatedExportRegistry(input.registry, gate);
  const mapped = nativeV4MappedCopyIds(gate.mapping);
  if (mapped.length !== 10 || new Set(mapped).size !== 10) {
    throw new Error("Exported PDF verification requires the approved 10 test copy IDs.");
  }
  if (artifact.docId !== gate.mapping[artifact.business][artifact.kind]) {
    throw new Error("Exported PDF is not bound to the allowlisted V4 copy.");
  }
  if (gate.business !== artifact.business || gate.kind !== artifact.kind) {
    throw new Error("Exported PDF brand or kind does not match the write gate.");
  }
  const registered = input.registry.get(artifact.docId);
  if (!registered) throw new Error("Exported PDF is not in the trusted private export registry.");
  if (registered.parentFolderId !== A8_ISOLATED_FOLDER_ID) {
    throw new Error("Exported PDF parent folder is not the private isolated folder.");
  }
  if (registered.business !== artifact.business || registered.kind !== artifact.kind) {
    throw new Error("Exported PDF brand or kind does not match the trusted registry.");
  }
  const live = readTrustedLiveRevision(input.liveReader, {
    docId: artifact.docId,
    business: artifact.business,
    kind: artifact.kind,
    liveRevisionId: input.liveRevisionId,
  });
  if (artifact.revisionId !== live.revisionId || registered.revisionId !== live.revisionId) {
    throw new Error("Exported PDF revision does not match the live registered copy.");
  }
  if (registered.invoiceNumber !== artifact.invoiceNumber) {
    throw new Error("Exported PDF invoice number does not match the trusted registry.");
  }
  const money = deriveMoney(artifact.amountExGst);
  if (!money) throw new Error("Exported PDF amount could not be verified.");
  if (normalizeAmount(artifact.amountExGst) !== normalizeAmount(money.ex)
    || normalizeAmount(artifact.gstAmount) !== normalizeAmount(money.gst)
    || normalizeAmount(artifact.totalIncGst) !== normalizeAmount(money.inc)) {
    throw new Error("Exported PDF amounts do not match the verified invoice total.");
  }
  if (normalizeAmount(registered.amountExGst) !== normalizeAmount(artifact.amountExGst)
    || normalizeAmount(registered.gstAmount) !== normalizeAmount(artifact.gstAmount)
    || normalizeAmount(registered.totalIncGst) !== normalizeAmount(artifact.totalIncGst)) {
    throw new Error("Exported PDF amounts do not match the trusted registry.");
  }
  if (!isPdf(artifact.taxInvoicePdf) || !isPdf(artifact.companionPdf)) {
    throw new Error("Exported PDF bytes are required.");
  }
  const taxSha = sha256PdfBytes(artifact.taxInvoicePdf);
  const companionSha = sha256PdfBytes(artifact.companionPdf);
  if (taxSha !== artifact.taxInvoiceSha256 || companionSha !== artifact.companionSha256) {
    throw new Error("Exported PDF SHA-256 does not match the bound bytes.");
  }
  if (taxSha !== registered.taxInvoiceSha256 || companionSha !== registered.companionSha256) {
    throw new Error("Exported PDF SHA-256 does not match the trusted registry.");
  }
  if (artifact.taxInvoiceSha256 === artifact.companionSha256) {
    throw new Error("Tax Invoice and companion PDF hashes must be distinct.");
  }
  return artifact;
}

export function bindIsolatedExportedPdf(input: Omit<IsolatedExportedPdfArtifact, "taxInvoiceSha256" | "companionSha256" | "gstAmount" | "totalIncGst"> & {
  gstAmount?: string;
  totalIncGst?: string;
}): IsolatedExportedPdfArtifact {
  const money = deriveMoney(input.amountExGst);
  if (!money) throw new Error("A verified ex-GST amount is required.");
  return {
    ...input,
    gstAmount: input.gstAmount ?? money.gst,
    totalIncGst: input.totalIncGst ?? money.inc,
    taxInvoiceSha256: sha256PdfBytes(input.taxInvoicePdf),
    companionSha256: sha256PdfBytes(input.companionPdf),
  };
}
