import { invoiceEditorEntity } from "@/lib/platform/invoices/editor/entities";
import { deriveMoney } from "@/lib/platform/invoices/tokens";
import { centsToDollarString, dollarsToCents } from "@/lib/platform/service-catalogue/money";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

export type A9ExtractedInvoiceContent = {
  invoiceNumber: string;
  business: InvoiceBusiness;
  amountExGstCents: number;
  amountIncGstCents: number;
  text: string;
};

function collectDocsText(node: unknown, out: string[]): void {
  if (!node || typeof node !== "object") return;
  const row = node as Record<string, unknown>;
  if (typeof row.content === "string") out.push(row.content);
  const textRun = row.textRun as { content?: unknown } | undefined;
  if (textRun && typeof textRun.content === "string") out.push(textRun.content);
  for (const value of Object.values(row)) {
    if (Array.isArray(value)) {
      for (const item of value) collectDocsText(item, out);
    } else if (value && typeof value === "object") {
      collectDocsText(value, out);
    }
  }
}

export function extractA9DocsText(document: unknown): string {
  const parts: string[] = [];
  collectDocsText(document, parts);
  return parts.join("");
}

export async function extractA9PdfText(bytes: Uint8Array): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: true });
  const pdf = await task.promise;
  const pages: string[] = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => ("str" in item ? item.str : "")).join("\n"));
  }
  await pdf.destroy();
  return pages.join("\n");
}

function businessFromText(text: string): InvoiceBusiness | null {
  const emoro = invoiceEditorEntity("emoro");
  const emporo = invoiceEditorEntity("emporo");
  const hasEmoro = text.includes(emoro.legalName) || text.includes(emoro.tradingName);
  const hasEmporo = text.includes(emporo.legalName) || text.includes(emporo.tradingName);
  if (hasEmoro && !hasEmporo) return "emoro";
  if (hasEmporo && !hasEmoro) return "emporo";
  return null;
}

function amountPresent(text: string, cents: number): boolean {
  const plain = centsToDollarString(cents);
  const grouped = Number(plain).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return text.includes(plain) || text.includes(grouped) || text.includes(`$${plain}`) || text.includes(`$${grouped}`);
}

export function parseA9InvoiceContent(text: string, expectedInvoiceNumber: string): A9ExtractedInvoiceContent {
  const invoiceNumber = expectedInvoiceNumber.trim();
  if (!invoiceNumber || !text.includes(invoiceNumber)) {
    throw new Error("Document content invoice number does not match the trusted confirmation.");
  }
  const business = businessFromText(text);
  if (!business) throw new Error("Document content business does not match the trusted confirmation.");
  return {
    invoiceNumber,
    business,
    amountExGstCents: 0,
    amountIncGstCents: 0,
    text,
  };
}

export function assertA9ContentMatchesConfirmation(input: {
  documentText: string;
  pdfText: string;
  business: InvoiceBusiness;
  kind: InvoiceKind;
  invoiceNumber: string;
  amountExGstCents: number;
  amountIncGstCents: number;
}): A9ExtractedInvoiceContent {
  const combined = `${input.documentText}\n${input.pdfText}`;
  const parsed = parseA9InvoiceContent(combined, input.invoiceNumber);
  if (parsed.business !== input.business) {
    throw new Error("Document content business does not match the trusted confirmation.");
  }
  const money = deriveMoney(centsToDollarString(input.amountExGstCents));
  if (!money) throw new Error("Trusted confirmation amount could not be verified.");
  if (dollarsToCents(money.inc) !== input.amountIncGstCents) {
    throw new Error("Trusted confirmation amounts do not match the verified invoice total.");
  }
  if (!amountPresent(combined, input.amountExGstCents)) {
    throw new Error("Document content ex-GST amount does not match the trusted confirmation.");
  }
  if (input.kind === "general" || input.kind === "final" || input.kind === "stage1" || input.kind === "stage2") {
    if (!amountPresent(combined, input.amountIncGstCents)) {
      throw new Error("Document content inc-GST amount does not match the trusted confirmation.");
    }
  }
  return {
    invoiceNumber: input.invoiceNumber,
    business: parsed.business,
    amountExGstCents: input.amountExGstCents,
    amountIncGstCents: input.amountIncGstCents,
    text: combined,
  };
}
