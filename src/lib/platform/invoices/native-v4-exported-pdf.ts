import { createHash } from "node:crypto";
import { deriveMoney } from "@/lib/platform/invoices/tokens";
import {
  nativeV4MappedCopyIds,
  type NativeV4WriteGate,
} from "@/lib/platform/invoices/native-v4-ids";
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
 * Trusted isolated exported-PDF adapter. Callers supply Google Docs-exported
 * bytes bound to an allowlisted V4 copy. This module never generates a PDF.
 */
export function verifyIsolatedExportedPdf(
  artifact: IsolatedExportedPdfArtifact,
  gate: NativeV4WriteGate,
): IsolatedExportedPdfArtifact {
  if (!gate) throw new Error("Exported PDF verification requires a mandatory write gate.");
  const mapped = nativeV4MappedCopyIds(gate.mapping);
  if (mapped.length !== 10 || new Set(mapped).size !== 10) {
    throw new Error("Exported PDF verification requires the approved 10 test copy IDs.");
  }
  if (artifact.docId !== gate.mapping[artifact.business][artifact.kind]) {
    throw new Error("Exported PDF is not bound to the allowlisted V4 copy.");
  }
  if (!artifact.revisionId.trim()) throw new Error("Exported PDF revision is required.");
  if (gate.business !== artifact.business || gate.kind !== artifact.kind) {
    throw new Error("Exported PDF brand or kind does not match the write gate.");
  }
  const money = deriveMoney(artifact.amountExGst);
  if (!money) throw new Error("Exported PDF amount could not be verified.");
  if (normalizeAmount(artifact.amountExGst) !== normalizeAmount(money.ex)
    || normalizeAmount(artifact.gstAmount) !== normalizeAmount(money.gst)
    || normalizeAmount(artifact.totalIncGst) !== normalizeAmount(money.inc)) {
    throw new Error("Exported PDF amounts do not match the verified invoice total.");
  }
  if (!isPdf(artifact.taxInvoicePdf) || !isPdf(artifact.companionPdf)) {
    throw new Error("Exported PDF bytes are required.");
  }
  if (sha256PdfBytes(artifact.taxInvoicePdf) !== artifact.taxInvoiceSha256
    || sha256PdfBytes(artifact.companionPdf) !== artifact.companionSha256) {
    throw new Error("Exported PDF SHA-256 does not match the bound bytes.");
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
