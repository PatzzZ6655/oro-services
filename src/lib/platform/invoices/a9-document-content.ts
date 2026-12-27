import { invoiceEditorEntity } from "@/lib/platform/invoices/editor/entities";
import { nativeV4PaymentSchedule } from "@/lib/platform/invoices/native-v4-schedule";
import { deriveMoney } from "@/lib/platform/invoices/tokens";
import { centsToDollarString, dollarsToCents } from "@/lib/platform/service-catalogue/money";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

export type A9ExtractedInvoiceContent = {
  invoiceNumber: string;
  business: InvoiceBusiness;
  amountExGstCents: number;
  amountIncGstCents: number;
  gstCents: number;
  payableExGstCents: number;
  payableIncGstCents: number;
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

function normalizeExtractedText(text: string): string {
  return text.replace(/\u200b/g, "").replace(/[\r\n\u000b\u000c\u2028\u2029]+/g, "\n");
}

export function extractA9DocsText(document: unknown): string {
  const parts: string[] = [];
  collectDocsText(document, parts);
  return normalizeExtractedText(parts.join(""));
}

export async function extractA9PdfText(bytes: Uint8Array): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // pdfjs transfers/detaches the ArrayBuffer it is given. Always pass a copy.
  const copy = Uint8Array.from(bytes);
  const task = pdfjs.getDocument({ data: copy, isEvalSupported: false, useSystemFonts: true });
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

function linesOf(text: string): string[] {
  return normalizeExtractedText(text).split("\n").map((line) => line.trim()).filter(Boolean);
}

function parseDollarToCents(raw: string): number | null {
  const cleaned = raw.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  try {
    return dollarsToCents(cleaned);
  } catch {
    return null;
  }
}

function escapeLabel(label: string): string {
  return label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function amountOnLine(line: string): number | null {
  const match = /^\$?\s*([0-9,]+(?:\.\d{1,2})?)$/.exec(line);
  if (!match) return null;
  return parseDollarToCents(match[1] ?? "");
}

function labeledCents(text: string, labels: readonly string[]): number | null {
  const lines = linesOf(text);
  for (const label of labels) {
    const escaped = escapeLabel(label);
    const sameLine = new RegExp(`^${escaped}(?:\\s*:\\s*|\\s+|\\$)\\$?\\s*([0-9,]+(?:\\.\\d{1,2})?)$`, "i");
    const labelOnly = new RegExp(`^${escaped}\\s*:?$`, "i");
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      const sameMatch = sameLine.exec(line);
      if (sameMatch) {
        const cents = parseDollarToCents(sameMatch[1] ?? "");
        if (cents !== null) return cents;
      }
      if (!labelOnly.test(line)) continue;
      const next = lines[index + 1];
      if (!next) continue;
      const cents = amountOnLine(next);
      if (cents !== null) return cents;
    }
  }
  return null;
}

function invoiceNumberFromText(text: string): string | null {
  for (const line of linesOf(text)) {
    if (/^(TEST[_-]|SYNTH-EMB-|SYNTH-EMP-|A9-TEST)/i.test(line)) return line;
    const labeled = /^(?:invoice(?:\s+number|\s+no\.?)?)\s*:\s*(\S+)$/i.exec(line);
    if (labeled?.[1]) return labeled[1];
  }
  return null;
}

function businessFromText(text: string): InvoiceBusiness | null {
  const emoro = invoiceEditorEntity("emoro");
  const emporo = invoiceEditorEntity("emporo");
  const lines = linesOf(text);
  const namesFor = (entity: { legalName: string; tradingName: string }) =>
    new Set([entity.legalName, entity.tradingName]);
  const emoroNames = namesFor(emoro);
  const emporoNames = namesFor(emporo);
  const identityValues: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const account = /^Account Name:\s*(.*)$/i.exec(line);
    if (account) {
      const sameLine = (account[1] ?? "").trim();
      identityValues.push(sameLine || (lines[index + 1] ?? ""));
      continue;
    }
    identityValues.push(line);
  }
  const hasEmoro = identityValues.some((value) => emoroNames.has(value));
  const hasEmporo = identityValues.some((value) => emporoNames.has(value));
  if (hasEmoro && !hasEmporo) return "emoro";
  if (hasEmporo && !hasEmoro) return "emporo";
  return null;
}

export function parseA9StructuredInvoiceContent(text: string, kind: InvoiceKind): A9ExtractedInvoiceContent {
  const invoiceNumber = invoiceNumberFromText(text);
  if (!invoiceNumber) throw new Error("Structured invoice number was not found.");
  const business = businessFromText(text);
  if (!business) throw new Error("Structured business identity was not found.");

  if (kind === "general") {
    const ex = labeledCents(text, ["Subtotal (excl. GST)", "Subtotal (Excl. GST)", "Subtotal"]);
    const gst = labeledCents(text, ["GST (10%)"]);
    const inc = labeledCents(text, ["AMOUNT DUE", "Total (incl. GST)", "Total (Incl. GST)", "Amount due"]);
    if (ex === null || gst === null || inc === null) {
      throw new Error("General invoice labeled payable fields are missing.");
    }
    return { invoiceNumber, business, amountExGstCents: ex, amountIncGstCents: inc, gstCents: gst, payableExGstCents: ex, payableIncGstCents: inc };
  }

  if (kind === "deposit") {
    const projectEx = labeledCents(text, ["Project total (excl. GST)", "Project Total (Excl. GST)"]);
    const depositEx = labeledCents(text, ["Deposit subtotal (excl. GST)", "Deposit (Excl. GST)"]);
    const gst = labeledCents(text, ["GST on deposit (10%)", "GST (10%)"]);
    const depositInc = labeledCents(text, ["AMOUNT DUE NOW", "Deposit (Incl. GST)"]);
    if (projectEx === null || depositEx === null || gst === null || depositInc === null) {
      throw new Error("Deposit invoice labeled payable fields are missing.");
    }
    return {
      invoiceNumber,
      business,
      amountExGstCents: projectEx,
      amountIncGstCents: depositInc,
      gstCents: gst,
      payableExGstCents: depositEx,
      payableIncGstCents: depositInc,
    };
  }

  if (kind === "stage1" || kind === "stage2") {
    const projectEx = labeledCents(text, ["Project total (excl. GST)", "Project Total (Excl. GST)"]);
    const gst = labeledCents(text, ["GST (10%)"]);
    const projectInc = labeledCents(text, ["Project total (incl. GST)", "Total (Incl. GST)"]);
    const dueNow = labeledCents(text, ["AMOUNT DUE NOW", "AMOUNT DUE", "Amount due now"]);
    if (projectEx === null || gst === null || projectInc === null || dueNow === null) {
      throw new Error("Stage invoice labeled payable fields are missing.");
    }
    return {
      invoiceNumber,
      business,
      amountExGstCents: projectEx,
      amountIncGstCents: projectInc,
      gstCents: gst,
      payableExGstCents: projectEx,
      payableIncGstCents: dueNow,
    };
  }

  const ex = labeledCents(text, ["Subtotal (excl. GST)", "Project total (excl. GST)", "Subtotal", "Balance subtotal (excl. GST)", "Final balance"]);
  const gst = labeledCents(text, ["GST (10%)"]);
  const inc = labeledCents(text, ["Total (incl. GST)", "Project total (incl. GST)"]);
  const balance = labeledCents(text, ["AMOUNT DUE NOW", "AMOUNT DUE", "Final balance due", "Balance due"]);
  if (ex === null || gst === null || inc === null || balance === null) {
    throw new Error("Final invoice labeled payable fields are missing.");
  }
  return {
    invoiceNumber,
    business,
    amountExGstCents: ex,
    amountIncGstCents: inc,
    gstCents: gst,
    payableExGstCents: ex,
    payableIncGstCents: balance,
  };
}

function expectedPayable(kind: InvoiceKind, amountExGstCents: number): {
  ex: number;
  gst: number;
  inc: number;
  payableEx: number;
  payableInc: number;
} {
  const money = deriveMoney(centsToDollarString(amountExGstCents));
  const schedule = nativeV4PaymentSchedule(centsToDollarString(amountExGstCents));
  if (!money || !schedule) throw new Error("Trusted confirmation amount could not be verified.");
  if (kind === "deposit") {
    return {
      ex: dollarsToCents(schedule.project.ex),
      gst: dollarsToCents(schedule.deposit.gst),
      inc: dollarsToCents(schedule.deposit.inc),
      payableEx: dollarsToCents(schedule.deposit.ex),
      payableInc: dollarsToCents(schedule.deposit.inc),
    };
  }
  if (kind === "stage1" || kind === "stage2") {
    const due = kind === "stage1" ? schedule.stage1 : schedule.stage2;
    return {
      ex: dollarsToCents(schedule.project.ex),
      gst: dollarsToCents(schedule.project.gst),
      inc: dollarsToCents(schedule.project.inc),
      payableEx: dollarsToCents(due.ex),
      payableInc: dollarsToCents(due.inc),
    };
  }
  if (kind === "final") {
    return {
      ex: dollarsToCents(schedule.project.ex),
      gst: dollarsToCents(schedule.project.gst),
      inc: dollarsToCents(schedule.project.inc),
      payableEx: dollarsToCents(schedule.remainingAfterDeposit.ex),
      payableInc: dollarsToCents(schedule.remainingAfterDeposit.inc),
    };
  }
  return {
    ex: dollarsToCents(money.ex),
    gst: dollarsToCents(money.gst),
    inc: dollarsToCents(money.inc),
    payableEx: dollarsToCents(money.ex),
    payableInc: dollarsToCents(money.inc),
  };
}

function assertParsedMatches(
  parsed: A9ExtractedInvoiceContent,
  input: {
    business: InvoiceBusiness;
    kind: InvoiceKind;
    invoiceNumber: string;
    amountExGstCents: number;
    amountIncGstCents: number;
  },
  source: "Doc" | "PDF",
): void {
  if (parsed.invoiceNumber !== input.invoiceNumber) {
    throw new Error(`${source} invoice number does not match the trusted confirmation.`);
  }
  if (parsed.business !== input.business) {
    throw new Error(`${source} business does not match the trusted confirmation.`);
  }
  const expected = expectedPayable(input.kind, input.amountExGstCents);
  if (input.kind === "general" && dollarsToCents(deriveMoney(centsToDollarString(input.amountExGstCents))!.inc) !== input.amountIncGstCents) {
    throw new Error("Trusted confirmation amounts do not match the verified invoice total.");
  }
  if (parsed.amountExGstCents !== expected.ex || parsed.gstCents !== expected.gst) {
    throw new Error(`${source} labeled ex-GST or GST amount does not match the trusted confirmation.`);
  }
  if (input.kind === "general" && parsed.amountIncGstCents !== expected.inc) {
    throw new Error(`${source} labeled inc-GST amount does not match the trusted confirmation.`);
  }
  if (input.kind === "deposit" && (parsed.payableExGstCents !== expected.payableEx || parsed.payableIncGstCents !== expected.payableInc)) {
    throw new Error(`${source} deposit amount due now does not match the trusted confirmation.`);
  }
  if ((input.kind === "stage1" || input.kind === "stage2") && parsed.payableIncGstCents !== expected.payableInc) {
    throw new Error(`${source} stage amount due now does not match the trusted confirmation.`);
  }
  if (input.kind === "final" && parsed.payableIncGstCents !== expected.payableInc) {
    throw new Error(`${source} final balance due does not match the trusted confirmation.`);
  }
  if ((input.kind === "stage1" || input.kind === "stage2" || input.kind === "final") && parsed.amountIncGstCents !== expected.inc) {
    throw new Error(`${source} labeled project inc-GST amount does not match the trusted confirmation.`);
  }
}

export function assertA9ContentMatchesConfirmation(input: {
  documentText: string;
  pdfText: string;
  business: InvoiceBusiness;
  kind: InvoiceKind;
  invoiceNumber: string;
  amountExGstCents: number;
  amountIncGstCents: number;
}): { document: A9ExtractedInvoiceContent; pdf: A9ExtractedInvoiceContent } {
  const document = parseA9StructuredInvoiceContent(input.documentText, input.kind);
  const pdf = parseA9StructuredInvoiceContent(input.pdfText, input.kind);
  assertParsedMatches(document, input, "Doc");
  assertParsedMatches(pdf, input, "PDF");
  return { document, pdf };
}
