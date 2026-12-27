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

const ACCENT: Record<InvoiceBusiness, string> = {
  emoro: "#826236",
  emporo: "#45697D",
};

function fingerprint(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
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

export function snapshotText(doc: NativeInvoiceSnapshot): string {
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

function paymentSection(text: string): string {
  const start = text.search(/Account Name/i);
  if (start < 0) return "";
  return text.slice(start);
}

function snapshotBankFingerprint(text: string): string | null {
  const section = paymentSection(text);
  const account = /Account Name:\s*([^\n]+)/i.exec(section)?.[1]?.trim() ?? "";
  const bsb = /BSB:\s*([0-9-]+)/i.exec(section)?.[1]?.trim() ?? "";
  const accountNumber = /Account Number:\s*([0-9]+)/i.exec(section)?.[1]?.trim() ?? "";
  if (!account || !bsb || !accountNumber) return null;
  return fingerprint(`${account}|${bsb}|${accountNumber}`);
}

/**
 * Brand/entity mapping is taken only from the live snapshot and image bytes.
 * Failures never include bank numbers, BSB, or tokens.
 */
export function verifyNativeV4BrandIdentity(doc: NativeInvoiceSnapshot, spec: NativeV4BrandSpec): void {
  const text = snapshotText(doc);
  if (!text.includes(spec.legalName) || text.includes(spec.otherLegalName)) {
    throw new Error("Invoice brand identity could not be verified.");
  }
  if (!text.includes(`ABN: ${spec.abn}`) && !text.includes(`ABN:${spec.abn}`)) {
    throw new Error("Invoice brand identity could not be verified.");
  }
  for (const label of spec.paymentLabels) {
    if (!text.includes(label)) throw new Error("Invoice payment field mapping could not be verified.");
  }
  if (!doc.logoBytes || doc.logoBytes.byteLength < 8) {
    throw new Error("Invoice logo identity could not be verified.");
  }
  if (sha256Bytes(doc.logoBytes) !== spec.logoSha256) {
    throw new Error("Invoice logo identity could not be verified.");
  }
  if ((doc.accentHex ?? "").toUpperCase() !== spec.accentHex.toUpperCase()) {
    throw new Error("Invoice brand accent could not be verified.");
  }
  const bank = snapshotBankFingerprint(text);
  if (!bank || bank !== nativeV4BankFingerprint(spec.business)) {
    throw new Error("Invoice payment field mapping could not be verified.");
  }
}
