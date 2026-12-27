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
  layout: "design-a" | "native-v4";
  previousClaimsPaidExGstCents?: number;
  balanceDueExGstCents?: number;
};

type StageScheduleRow = {
  name: "deposit" | "stage1" | "stage2" | "final" | "total";
  ex: number;
  gst: number;
  inc: number;
  status: string;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function collectParagraphText(paragraph: unknown, out: string[]): void {
  const row = asRecord(paragraph);
  if (!row || !Array.isArray(row.elements)) return;
  for (const element of row.elements) {
    const item = asRecord(element);
    const textRun = asRecord(item?.textRun);
    if (textRun && typeof textRun.content === "string") {
      out.push(textRun.content);
    }
  }
}

function collectStructuralElements(content: unknown, out: string[]): void {
  if (!Array.isArray(content)) return;
  for (const item of content) {
    const element = asRecord(item);
    if (!element) continue;
    if (element.paragraph) {
      collectParagraphText(element.paragraph, out);
      continue;
    }
    const table = asRecord(element.table);
    if (table && Array.isArray(table.tableRows)) {
      for (const tableRow of table.tableRows) {
        const row = asRecord(tableRow);
        if (!row || !Array.isArray(row.tableCells)) continue;
        for (const cell of row.tableCells) {
          const cellRow = asRecord(cell);
          const before = out.length;
          collectStructuralElements(cellRow?.content, out);
          const cellText = out.slice(before).join("");
          if (cellText && !/[\r\n\u000b\u000c\u2028\u2029]$/.test(cellText)) out.push("\n");
        }
      }
      continue;
    }
    const tableOfContents = asRecord(element.tableOfContents);
    if (tableOfContents) collectStructuralElements(tableOfContents.content, out);
  }
}

function collectDocsBodyText(document: unknown, out: string[]): void {
  const root = asRecord(document);
  if (!root) return;
  const body = asRecord(root.body);
  if (body) {
    collectStructuralElements(body.content, out);
    return;
  }
  if (!Array.isArray(root.tabs)) return;
  for (const tab of root.tabs) {
    const tabRow = asRecord(tab);
    const documentTab = asRecord(tabRow?.documentTab);
    const tabBody = asRecord(documentTab?.body);
    if (tabBody) collectStructuralElements(tabBody.content, out);
  }
}

function normalizeExtractedText(text: string): string {
  return text.replace(/\u200b/g, "").replace(/[\r\n\u000b\u000c\u2028\u2029]+/g, "\n");
}

export function normalizeA9ExtractedText(text: string): string {
  return normalizeExtractedText(text);
}

export function extractA9DocsText(document: unknown): string {
  const parts: string[] = [];
  collectDocsBodyText(document, parts);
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
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) return null;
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
  const match = /^-?\$?\s*-?([0-9,]+(?:\.\d{1,2})?)$/.exec(line.replace(/−/g, "-"));
  if (!match) return null;
  const signed = line.replace(/−/g, "-").includes("-") ? `-${match[1]}` : (match[1] ?? "");
  return parseDollarToCents(signed);
}

function uniqueCents(values: number[], field: string): number | null {
  if (values.length === 0) return null;
  const unique = [...new Set(values)];
  if (unique.length > 1) {
    throw new Error(`Duplicate conflicting labels for ${field}.`);
  }
  return unique[0] ?? null;
}

function labeledCents(text: string, labels: readonly string[], field = labels[0] ?? "amount"): number | null {
  const lines = linesOf(text);
  const found: number[] = [];
  for (const label of labels) {
    const escaped = escapeLabel(label);
    const sameLine = new RegExp(`^${escaped}(?:\\s*:\\s*|\\s+|\\$)\\$?\\s*(-?\\$?\\s*-?[0-9,]+(?:\\.\\d{1,2})?)$`, "i");
    const labelOnly = new RegExp(`^${escaped}\\s*:?$`, "i");
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      const sameMatch = sameLine.exec(line);
      if (sameMatch) {
        const cents = amountOnLine(sameMatch[1] ?? "") ?? parseDollarToCents((sameMatch[1] ?? "").replace(/[$,\s]/g, ""));
        if (cents !== null) found.push(cents);
        continue;
      }
      if (!labelOnly.test(line)) continue;
      const next = lines[index + 1];
      if (!next) continue;
      const cents = amountOnLine(next);
      if (cents !== null) found.push(cents);
    }
    if (found.length > 0) return uniqueCents(found, field);
  }
  return uniqueCents(found, field);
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

function rowName(line: string): StageScheduleRow["name"] | null {
  if (/^TOTAL\b/i.test(line)) return "total";
  if (/^Deposit\b/i.test(line)) return "deposit";
  if (/^Stage 1\b/i.test(line)) return "stage1";
  if (/^Stage 2\b/i.test(line)) return "stage2";
  if (/^Final\b/i.test(line)) return "final";
  return null;
}

function moneyTokens(line: string): number[] {
  const found: number[] = [];
  for (const match of line.replace(/−/g, "-").matchAll(/-?\$?\s*-?[0-9,]+\.\d{2}/g)) {
    const cents = amountOnLine(match[0] ?? "");
    if (cents !== null) found.push(cents);
  }
  return found;
}

function statusTokens(line: string): string[] {
  return [...line.matchAll(/\b(Paid|Due Now|Pending)\b/gi)].map((match) => (match[1] ?? "").replace(/\s+/g, " "));
}

function isScheduleBoundary(line: string): boolean {
  return rowName(line) !== null || /^AMOUNT DUE THIS STAGE\b/i.test(line) || /^Payment terms\b/i.test(line);
}

const STAGE_SCHEDULE_HEADER_MARKERS = [
  /STAGE\s*\/\s*MILESTONE/i,
  /EXCL\.?\s*GST/i,
  /GST\s*\(\s*10%\s*\)/i,
  /INCL\.?\s*GST/i,
  /\bSTATUS\b/i,
] as const;

function headerWindowComplete(text: string): boolean {
  return STAGE_SCHEDULE_HEADER_MARKERS.every((marker) => marker.test(text));
}

function findStageScheduleTable(lines: string[]): { bodyStart: number; bodyEnd: number } | null {
  const headers: { start: number; end: number }[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!/STAGE\s*\/\s*MILESTONE/i.test(lines[index]!)) continue;
    let end = index;
    let joined = lines[index]!;
    while (end + 1 < lines.length && end - index < 8 && !/\bSTATUS\b/i.test(joined)) {
      end += 1;
      joined = `${joined} ${lines[end]!}`;
    }
    if (!headerWindowComplete(joined)) {
      throw new Error("Stage schedule table header is missing.");
    }
    headers.push({ start: index, end });
    index = end;
  }
  if (headers.length > 1) {
    throw new Error("Stage schedule table header is duplicated.");
  }
  if (headers.length === 0) {
    if (lines.some((line) => /^AMOUNT DUE THIS STAGE\b/i.test(line))) {
      throw new Error("Stage schedule table header is missing.");
    }
    return null;
  }
  const header = headers[0]!;
  const bodyStart = header.end + 1;
  let bodyEnd = lines.length;
  for (let index = bodyStart; index < lines.length; index += 1) {
    if (/^AMOUNT DUE THIS STAGE\b/i.test(lines[index]!) || /^Payment terms\b/i.test(lines[index]!)) {
      bodyEnd = index;
      break;
    }
  }
  return { bodyStart, bodyEnd };
}

function parseStageSchedule(text: string): StageScheduleRow[] | null {
  const lines = linesOf(text);
  const table = findStageScheduleTable(lines);
  if (!table) return null;
  const body = lines.slice(table.bodyStart, table.bodyEnd);
  const rows: StageScheduleRow[] = [];
  for (let index = 0; index < body.length; index += 1) {
    const name = rowName(body[index]!);
    if (!name) continue;
    let end = index + 1;
    while (end < body.length && !isScheduleBoundary(body[end]!)) end += 1;
    const joined = body.slice(index, end).join(" ");
    const amounts = moneyTokens(joined);
    if (amounts.length !== 3) {
      throw new Error(`Stage schedule ${name} must contain exactly three labeled amounts.`);
    }
    const statuses = [...new Set(statusTokens(joined).map((status) => status.toLowerCase()))];
    if (name !== "total" && statuses.length !== 1) {
      throw new Error(`Stage schedule ${name} status is missing or conflicting.`);
    }
    rows.push({
      name,
      ex: amounts[0]!,
      gst: amounts[1]!,
      inc: amounts[2]!,
      status: name === "total" ? "total" : statuses[0]!,
    });
  }
  const names = rows.map((row) => row.name);
  if (!["deposit", "stage1", "stage2", "final", "total"].every((name) => names.includes(name as StageScheduleRow["name"]))) {
    return null;
  }
  for (const name of ["deposit", "stage1", "stage2", "final", "total"] as const) {
    const matches = rows.filter((row) => row.name === name);
    const unique = new Set(matches.map((row) => `${row.ex}|${row.gst}|${row.inc}|${row.status.toLowerCase()}`));
    if (unique.size > 1) throw new Error(`Duplicate conflicting schedule rows for ${name}.`);
  }
  return ["deposit", "stage1", "stage2", "final", "total"].map((name) => rows.find((row) => row.name === name)!);
}

function expectedStageStatus(kind: "stage1" | "stage2"): Record<"deposit" | "stage1" | "stage2" | "final", string> {
  if (kind === "stage1") {
    return { deposit: "paid", stage1: "due now", stage2: "pending", final: "pending" };
  }
  return { deposit: "paid", stage1: "paid", stage2: "due now", final: "pending" };
}

function parseDesignAStage(text: string, kind: "stage1" | "stage2", invoiceNumber: string, business: InvoiceBusiness): A9ExtractedInvoiceContent | null {
  const rows = parseStageSchedule(text);
  if (!rows) return null;
  const expected = expectedStageStatus(kind);
  for (const name of ["deposit", "stage1", "stage2", "final"] as const) {
    const row = rows.find((item) => item.name === name)!;
    if (row.status.toLowerCase() !== expected[name]) {
      throw new Error(`Stage schedule ${name} status does not match ${kind}.`);
    }
  }
  const total = rows.find((row) => row.name === "total")!;
  const due = rows.find((row) => row.name === kind)!;
  const dueNow = labeledCents(text, ["AMOUNT DUE THIS STAGE", "AMOUNT DUE NOW", "Amount due now"], "stage amount due");
  if (dueNow === null) throw new Error("Stage invoice labeled payable fields are missing.");
  if (dueNow !== due.inc) {
    throw new Error("Stage amount due does not match the Due Now schedule row.");
  }
  return {
    invoiceNumber,
    business,
    amountExGstCents: total.ex,
    amountIncGstCents: total.inc,
    gstCents: due.gst,
    payableExGstCents: due.ex,
    payableIncGstCents: dueNow,
    layout: "design-a",
  };
}

function parseDesignAFinal(text: string, invoiceNumber: string, business: InvoiceBusiness): A9ExtractedInvoiceContent | null {
  const previous = labeledCents(text, ["Less: Previous claims paid (excl. GST)"], "previous claims paid");
  const balanceEx = labeledCents(text, ["Balance due (excl. GST)"], "balance due excl GST");
  const balanceGst = labeledCents(text, ["GST on balance (10%)"], "GST on balance");
  if (previous === null && balanceEx === null && balanceGst === null) return null;
  const subtotal = labeledCents(text, ["Subtotal (excl. GST)", "Subtotal (Excl. GST)"], "final subtotal");
  const dueNow = labeledCents(text, ["AMOUNT DUE NOW", "AMOUNT DUE"], "final amount due now");
  if (subtotal === null || previous === null || balanceEx === null || balanceGst === null || dueNow === null) {
    throw new Error("Final invoice labeled payable fields are missing.");
  }
  const previousAbs = Math.abs(previous);
  if (balanceEx !== subtotal - previousAbs) {
    throw new Error("Final balance due does not equal subtotal minus previous claims paid.");
  }
  if (dueNow !== balanceEx + balanceGst) {
    throw new Error("Final amount due now does not equal balance due plus GST on balance.");
  }
  return {
    invoiceNumber,
    business,
    amountExGstCents: subtotal,
    amountIncGstCents: dueNow,
    gstCents: balanceGst,
    payableExGstCents: balanceEx,
    payableIncGstCents: dueNow,
    layout: "design-a",
    previousClaimsPaidExGstCents: previousAbs,
    balanceDueExGstCents: balanceEx,
  };
}

export function parseA9StructuredInvoiceContent(text: string, kind: InvoiceKind): A9ExtractedInvoiceContent {
  const invoiceNumber = invoiceNumberFromText(text);
  if (!invoiceNumber) throw new Error("Structured invoice number was not found.");
  const business = businessFromText(text);
  if (!business) throw new Error("Structured business identity was not found.");

  if (kind === "general") {
    const ex = labeledCents(text, ["Subtotal (excl. GST)", "Subtotal (Excl. GST)", "Subtotal"], "general subtotal");
    const gst = labeledCents(text, ["GST (10%)"], "general GST");
    const inc = labeledCents(text, ["AMOUNT DUE", "Total (incl. GST)", "Total (Incl. GST)", "Amount due"], "general amount due");
    if (ex === null || gst === null || inc === null) {
      throw new Error("General invoice labeled payable fields are missing.");
    }
    return { invoiceNumber, business, amountExGstCents: ex, amountIncGstCents: inc, gstCents: gst, payableExGstCents: ex, payableIncGstCents: inc, layout: "design-a" };
  }

  if (kind === "deposit") {
    const projectEx = labeledCents(text, ["Project total (excl. GST)", "Project Total (Excl. GST)"], "deposit project ex GST");
    const depositEx = labeledCents(text, ["Deposit subtotal (excl. GST)", "Deposit (Excl. GST)"], "deposit subtotal");
    const gst = labeledCents(text, ["GST on deposit (10%)", "GST (10%)"], "deposit GST");
    const depositInc = labeledCents(text, ["AMOUNT DUE NOW", "Deposit (Incl. GST)"], "deposit amount due now");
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
      layout: labeledCents(text, ["GST on deposit (10%)"], "deposit GST") !== null ? "design-a" : "native-v4",
    };
  }

  if (kind === "stage1" || kind === "stage2") {
    const designA = parseDesignAStage(text, kind, invoiceNumber, business);
    if (designA) return designA;
    const projectEx = labeledCents(text, ["Project total (excl. GST)", "Project Total (Excl. GST)"], "stage project ex GST");
    const gst = labeledCents(text, ["GST (10%)"], "stage GST");
    const projectInc = labeledCents(text, ["Project total (incl. GST)", "Total (Incl. GST)"], "stage project inc GST");
    const dueNow = labeledCents(text, ["AMOUNT DUE THIS STAGE", "AMOUNT DUE NOW", "AMOUNT DUE", "Amount due now"], "stage amount due");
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
      layout: "native-v4",
    };
  }

  const designAFinal = parseDesignAFinal(text, invoiceNumber, business);
  if (designAFinal) return designAFinal;

  const ex = labeledCents(text, ["Subtotal (excl. GST)", "Project total (excl. GST)", "Subtotal"], "final subtotal");
  const gst = labeledCents(text, ["GST (10%)"], "final GST");
  const inc = labeledCents(text, ["Total (incl. GST)", "Project total (incl. GST)"], "final project inc GST");
  const balance = labeledCents(text, ["AMOUNT DUE NOW", "AMOUNT DUE", "Final balance due", "Balance due"], "final balance due");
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
    layout: "native-v4",
  };
}

function expectedPayable(kind: InvoiceKind, amountExGstCents: number, layout: "design-a" | "native-v4"): {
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
      gst: layout === "design-a" ? dollarsToCents(due.gst) : dollarsToCents(schedule.project.gst),
      inc: dollarsToCents(schedule.project.inc),
      payableEx: dollarsToCents(due.ex),
      payableInc: dollarsToCents(due.inc),
    };
  }
  if (kind === "final") {
    if (layout === "design-a") {
      return {
        ex: dollarsToCents(schedule.project.ex),
        gst: dollarsToCents(schedule.final.gst),
        inc: dollarsToCents(schedule.final.inc),
        payableEx: dollarsToCents(schedule.final.ex),
        payableInc: dollarsToCents(schedule.final.inc),
      };
    }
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
  const expected = expectedPayable(input.kind, input.amountExGstCents, parsed.layout);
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
  if (input.kind === "final" && parsed.layout === "design-a") {
    if (parsed.previousClaimsPaidExGstCents == null || parsed.balanceDueExGstCents == null) {
      throw new Error(`${source} final previous claims or balance due is missing.`);
    }
    if (parsed.balanceDueExGstCents !== parsed.amountExGstCents - parsed.previousClaimsPaidExGstCents) {
      throw new Error(`${source} final balance due does not equal subtotal minus previous claims paid.`);
    }
    if (parsed.payableExGstCents !== expected.payableEx) {
      throw new Error(`${source} final balance due does not match the trusted confirmation.`);
    }
  }
  if ((input.kind === "stage1" || input.kind === "stage2" || (input.kind === "final" && parsed.layout === "native-v4")) && parsed.amountIncGstCents !== expected.inc) {
    throw new Error(`${source} labeled project inc-GST amount does not match the trusted confirmation.`);
  }
  if (input.kind === "final" && parsed.layout === "design-a" && parsed.amountIncGstCents !== expected.inc) {
    throw new Error(`${source} final amount due now does not match the trusted confirmation.`);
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
