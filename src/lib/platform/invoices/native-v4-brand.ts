import { createHash } from "node:crypto";
import { invoiceEditorEntity } from "@/lib/platform/invoices/editor/entities";
import type { InvoiceBusiness } from "@/lib/platform/invoices/tokens";
import type { NativeInvoiceSnapshot } from "@/lib/platform/invoices/native-doc-v4";

export type NativeV4BrandSpec = {
  business: InvoiceBusiness;
  legalName: string;
  otherLegalName: string;
  abn: string;
  accentHex: string;
  logoSha256: string;
  paymentLabels: readonly ["Account Name", "BSB", "Account Number"];
};

export type NativeV4BrandEvidence = {
  text: string;
  logoSha256: string;
  accentHex: string;
  bankFingerprint: string;
};

const ACCENT: Record<InvoiceBusiness, string> = {
  emoro: "#826236",
  emporo: "#45697D",
};

function fingerprint(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function nativeV4BrandSpec(business: InvoiceBusiness, logoSha256: string): NativeV4BrandSpec {
  const entity = invoiceEditorEntity(business);
  const other = invoiceEditorEntity(business === "emoro" ? "emporo" : "emoro");
  return {
    business,
    legalName: entity.legalName,
    otherLegalName: other.legalName,
    abn: entity.abn,
    accentHex: ACCENT[business],
    logoSha256,
    paymentLabels: ["Account Name", "BSB", "Account Number"],
  };
}

export function nativeV4BankFingerprint(business: InvoiceBusiness): string {
  const bank = invoiceEditorEntity(business).bank;
  return fingerprint(`${bank.accountName}|${bank.bsb}|${bank.accountNumber}`);
}

function snapshotText(doc: NativeInvoiceSnapshot): string {
  const walk = (elements: NativeInvoiceSnapshot["content"]): string =>
    elements.map((element) => {
      if (element.paragraph) {
        return element.paragraph.elements.map((run) => run.textRun?.content ?? "").join("");
      }
      if (element.table) {
        return element.table.tableRows
          .flatMap((row) => row.tableCells.flatMap((cell) => walk(cell.content)))
          .join("");
      }
      return "";
    }).join("");
  return walk(doc.content);
}

function hasLogo(doc: NativeInvoiceSnapshot): boolean {
  const walk = (elements: NativeInvoiceSnapshot["content"]): boolean =>
    elements.some((element) => {
      if (element.paragraph?.elements.some((run) => run.inlineObjectElement)) return true;
      if (element.table) {
        return element.table.tableRows.some((row) => row.tableCells.some((cell) => walk(cell.content)));
      }
      return false;
    });
  return walk(doc.content);
}

/**
 * Brand/entity mapping check. Failures never include bank numbers, BSB, or tokens.
 */
export function verifyNativeV4BrandIdentity(
  doc: NativeInvoiceSnapshot,
  spec: NativeV4BrandSpec,
  evidence: NativeV4BrandEvidence,
): void {
  const text = evidence.text || snapshotText(doc);
  if (!text.includes(spec.legalName) || text.includes(spec.otherLegalName)) {
    throw new Error("Invoice brand identity could not be verified.");
  }
  if (!text.includes(`ABN: ${spec.abn}`) && !text.includes(`ABN:${spec.abn}`) && !text.includes(spec.abn)) {
    throw new Error("Invoice brand identity could not be verified.");
  }
  for (const label of spec.paymentLabels) {
    if (!text.includes(label)) throw new Error("Invoice payment field mapping could not be verified.");
  }
  if (!hasLogo(doc) || evidence.logoSha256 !== spec.logoSha256) {
    throw new Error("Invoice logo identity could not be verified.");
  }
  if (evidence.accentHex.toUpperCase() !== spec.accentHex.toUpperCase()) {
    throw new Error("Invoice brand accent could not be verified.");
  }
  if (evidence.bankFingerprint !== nativeV4BankFingerprint(spec.business)) {
    throw new Error("Invoice payment field mapping could not be verified.");
  }
}

export function brandEvidenceFromSynthetic(input: {
  business: InvoiceBusiness;
  logoSha256: string;
  accentHex: string;
}): NativeV4BrandEvidence {
  const entity = invoiceEditorEntity(input.business);
  return {
    text: [
      entity.legalName,
      `ABN: ${entity.abn}`,
      "Account Name",
      "BSB",
      "Account Number",
    ].join("\n"),
    logoSha256: input.logoSha256,
    accentHex: input.accentHex,
    bankFingerprint: nativeV4BankFingerprint(input.business),
  };
}
