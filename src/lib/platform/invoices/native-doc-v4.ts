/**
 * Phase 1A-3: native Google Docs template-copy migration.
 *
 * Pure request planners, not a replacement PDF generator. Callers must read a
 * fresh revision after each successful batch. Never run on source templates,
 * issued invoices, or a customer-facing document. The existing invoice copy,
 * fill, review and PDF export paths are intentionally unchanged.
 */
import { invoiceShowsPriceListQr, type TaxInvoiceQrPlan } from "./invoice-qr";
import { assertNativeV4WriteTarget, originalInvoiceTemplateIdSet, type NativeV4WriteGate } from "./native-v4-ids";
import {
  NATIVE_V4_QR_LABEL_PRICE_LIST,
  NATIVE_V4_QR_LABEL_TERMS,
  NATIVE_V4_QR_PDF_POINTS,
  nativeV4AccentRgb,
} from "./native-v4-spec";
import type { InvoiceBusiness, InvoiceKind } from "./tokens";

type Request = Record<string, unknown>;
type Color = { red: number; green: number; blue: number };
type Border = { width?: { magnitude?: number } };
type Cell = {
  content: readonly Element[];
  tableCellStyle?: Partial<Record<Side, Border>> & { rowSpan?: number; columnSpan?: number };
};
type Table = { rows: number; columns: number; tableRows: readonly { tableCells: readonly Cell[] }[] };
type Run = { startIndex?: number; endIndex?: number; textRun?: { content: string }; inlineObjectElement?: unknown };
type Element = {
  startIndex: number;
  endIndex: number;
  paragraph?: { elements: readonly Run[] };
  table?: Table;
};
export type NativeInvoiceSnapshot = {
  documentId: string;
  revisionId: string;
  tabId: string;
  content: readonly Element[];
  parentFolderId?: string;
  logoBytes?: Uint8Array;
  accentHex?: string;
};
type Side = "borderTop" | "borderBottom" | "borderLeft" | "borderRight";

const black = { red: 0, green: 0, blue: 0 };
const white = { red: 1, green: 1, blue: 1 };
const gray = { red: .83, green: .83, blue: .83 };
const accent: Record<InvoiceBusiness, Color> = {
  emoro: nativeV4AccentRgb("emoro"),
  emporo: nativeV4AccentRgb("emporo"),
};
const sides: readonly Side[] = ["borderTop", "borderBottom", "borderLeft", "borderRight"];
const pt = (magnitude: number) => ({ magnitude, unit: "PT" });
const rgb = (color: Color) => ({ color: { rgbColor: color } });
const border = (color: Color, width: number) => ({ color: rgb(color), width: pt(width), dashStyle: "SOLID" });
const range = (doc: NativeInvoiceSnapshot, startIndex: number, endIndex: number) => ({ startIndex, endIndex, tabId: doc.tabId });
const location = (doc: NativeInvoiceSnapshot, index: number) => ({ index, tabId: doc.tabId });
const paraText = (e: Element) => e.paragraph?.elements.map(run => run.textRun?.content ?? "").join("") ?? "";
const hasImage = (e: Element) => Boolean(e.paragraph?.elements.some(run => run.inlineObjectElement));
const blank = (e: Element) => Boolean(e.paragraph && !hasImage(e) && !paraText(e).trim());
const paragraphs = (elements: readonly Element[]): Element[] => elements.flatMap(e =>
  e.paragraph ? [e] : e.table ? e.table.tableRows.flatMap(r => r.tableCells.flatMap(c => paragraphs(c.content))) : [],
);
const tables = (elements: readonly Element[]): (Element & { table: Table })[] =>
  elements.filter((e): e is Element & { table: Table } => !!e.table);
const nestedTables = (elements: readonly Element[]): (Element & { table: Table })[] =>
  tables(elements).flatMap(e => [e, ...e.table.tableRows.flatMap(r => r.tableCells.flatMap(c => nestedTables(c.content)))]);
const isStage = (kind: InvoiceKind) => kind === "stage1" || kind === "stage2";
const isSingleBank = (kind: InvoiceKind) => kind === "deposit" || isStage(kind);

function checkShape(doc: NativeInvoiceSnapshot, business: InvoiceBusiness) {
  const top = tables(doc.content);
  const header = top[0];
  if (!doc.documentId || !doc.revisionId || !doc.tabId || !header || header.table.rows !== 2 || header.table.columns !== 2) {
    throw new Error("Unexpected native invoice header.");
  }
  const hp = paragraphs([header]);
  if (!hp.some(hasImage) || !hp.some(p => /(?:TAX|DEPOSIT) INVOICE/.test(paraText(p))) ||
      !hp.some(p => /ABN:/.test(paraText(p)))) {
    throw new Error("Unexpected native invoice header.");
  }
  const entity = business === "emoro" ? "Emoro Building Pty Ltd" : "Emporo Plumbing Pty Ltd";
  const text = paragraphs(doc.content).map(paraText).join("");
  const payment = top.at(-1);
  if (!payment || !paragraphs([payment]).map(paraText).join("").includes(entity)) {
    throw new Error("Invoice company could not be verified in the payment area.");
  }
  const other = business === "emoro" ? "Emporo Plumbing Pty Ltd" : "Emoro Building Pty Ltd";
  if (text.includes(other)) throw new Error("Mixed invoice companies.");
  return top;
}

function cellStyle(doc: NativeInvoiceSnapshot, index: number, rowIndex: number, columnIndex: number,
  rowSpan: number, columnSpan: number, tableCellStyle: Record<string, unknown>, fields: string): Request {
  return { updateTableCellStyle: {
    tableRange: { tableCellLocation: { tableStartLocation: location(doc, index), rowIndex, columnIndex }, rowSpan, columnSpan },
    tableCellStyle, fields,
  } };
}

/** Revision-locked batch descriptor for an explicitly designated disposable copy. */
export function nativeV4CopyBatch(
  sourceDocumentId: string,
  copy: NativeInvoiceSnapshot,
  requests: readonly Request[],
  gate: NativeV4WriteGate,
) {
  if (!gate) throw new Error("V4 writes require a mandatory write gate.");
  assertNativeV4WriteTarget({
    sourceDocumentId,
    copyDocumentId: copy.documentId,
    revisionId: copy.revisionId,
    liveParentFolderId: copy.parentFolderId ?? "",
    gate: { ...gate, copyParentFolderId: copy.parentFolderId ?? gate.copyParentFolderId },
  });
  return { documentId: copy.documentId, requests, writeControl: { requiredRevisionId: copy.revisionId } };
}

/** All visible text black; existing non-header rules gray; no content removal. */
export function planNativeV4Style(doc: NativeInvoiceSnapshot, business: InvoiceBusiness): Request[] {
  const [header, ...rest] = checkShape(doc, business);
  const end = doc.content.at(-1)?.endIndex;
  if (!end || end <= 2) throw new Error("Invoice body is empty.");
  const out: Request[] = [{ updateTextStyle: {
    range: range(doc, 1, end - 1), textStyle: { foregroundColor: rgb(black) }, fields: "foregroundColor",
  } }];
  for (const { startIndex, table } of rest) {
    if (table.tableRows.some(r => r.tableCells.some(c => (c.tableCellStyle?.rowSpan ?? 1) > 1 ||
      (c.tableCellStyle?.columnSpan ?? 1) > 1))) throw new Error("Unexpected merged body table.");
    out.push(cellStyle(doc, startIndex, 0, 0, table.rows, table.columns, { backgroundColor: rgb(white) }, "backgroundColor"));
    table.tableRows.forEach((r, row) => r.tableCells.forEach((c, col) => {
      const style: Record<string, unknown> = {};
      for (const side of sides) if ((c.tableCellStyle?.[side]?.width?.magnitude ?? 0) > 0) style[side] = border(gray, .5);
      if (Object.keys(style).length) out.push(cellStyle(doc, startIndex, row, col, 1, 1, style, Object.keys(style).join(",")));
    }));
  }
  out.push(cellStyle(doc, header.startIndex, 1, 0, 1, header.table.columns, { borderBottom: border(accent[business], 1.5) }, "borderBottom"));
  return out;
}

/** Only legacy Deposit/Stage bank cells: replace the gap, not the bank numbers. */
export function planNativeV4BankColumns(doc: NativeInvoiceSnapshot, business: InvoiceBusiness, kind: InvoiceKind): Request[] {
  if (!isSingleBank(kind)) return [];
  const bank = checkShape(doc, business).at(-1)!;
  if (bank.table.rows !== 1 || bank.table.columns !== 1) throw new Error("Unexpected legacy payment table.");
  const p = bank.table.tableRows[0]?.tableCells[0]?.content.find(e => paraText(e).startsWith("BSB:"));
  const gap = p && / {2,}(?=Account Number:)/.exec(paraText(p));
  if (!p || !gap || !gap[0].length) throw new Error("Unexpected bank field layout.");
  const at = p.startIndex + gap.index;
  const index = bank.startIndex;
  const tableStartLocation = location(doc, index);
  return [
    { deleteContentRange: { range: range(doc, at, at + gap[0].length) } },
    { insertText: { location: location(doc, at), text: "\n" } },
    { insertTableColumn: { tableCellLocation: { tableStartLocation, rowIndex: 0, columnIndex: 0 }, insertRight: true } },
    ...[352, 99].map((width, col) => ({ updateTableColumnProperties: {
      tableStartLocation, columnIndices: [col], tableColumnProperties: { widthType: "FIXED_WIDTH", width: pt(width) }, fields: "widthType,width",
    } })),
    cellStyle(doc, index, 0, 1, 1, 1, { backgroundColor: rgb(white), contentAlignment: "MIDDLE" }, "backgroundColor,contentAlignment"),
    cellStyle(doc, index, 0, 0, 1, 1, { borderRight: border(gray, 0) }, "borderRight"),
    cellStyle(doc, index, 0, 1, 1, 1, { borderLeft: border(gray, 0) }, "borderLeft"),
  ];
}

function qrImage(doc: NativeInvoiceSnapshot, at: number, imageUri: string): Request {
  if (!imageUri) throw new Error("A verified QR image is required.");
  return { insertInlineImage: { location: location(doc, at), uri: imageUri, objectSize: { width: pt(NATIVE_V4_QR_PDF_POINTS), height: pt(NATIVE_V4_QR_PDF_POINTS) } } };
}
function qrStyle(doc: NativeInvoiceSnapshot, at: number, label: string): Request[] {
  const labelAt = at + 2;
  return [
    { updateParagraphStyle: { range: range(doc, at, labelAt + label.length),
      paragraphStyle: { alignment: "CENTER", spaceAbove: pt(0), spaceBelow: pt(0) }, fields: "alignment,spaceAbove,spaceBelow" } },
    { updateTextStyle: { range: range(doc, labelAt, labelAt + label.length),
      textStyle: { foregroundColor: rgb(black), fontSize: pt(8), bold: true }, fields: "foregroundColor,fontSize,bold,link" } },
  ];
}
function emptyQr(doc: NativeInvoiceSnapshot, at: number, label: string, imageUri: string): Request[] {
  return [{ insertText: { location: location(doc, at), text: "\n" + label } }, qrImage(doc, at, imageUri), ...qrStyle(doc, at, label)];
}

/** Fresh read required after the bank-column batch. No QR payload is logged. */
export function planNativeV4TermsQr(doc: NativeInvoiceSnapshot, business: InvoiceBusiness, kind: InvoiceKind, imageUri: string): Request[] {
  const bank = checkShape(doc, business).at(-1)!;
  if (isSingleBank(kind)) {
    const cells = bank.table.tableRows[0]?.tableCells;
    if (bank.table.rows !== 1 || bank.table.columns !== 2 || !cells?.[1]?.content.length ||
        !cells[1].content.every(blank)) throw new Error("Unexpected empty QR cell.");
    const account = cells[0].content.find(e => paraText(e).startsWith("Account Name:"));
    if (!account || !cells[0].content.some(e => paraText(e).startsWith("BSB:")) ||
        !cells[0].content.some(e => paraText(e).startsWith("Account Number:"))) throw new Error("Separate payment fields are required.");
    return [
      { updateParagraphStyle: { range: range(doc, account.startIndex, account.endIndex - 1),
        paragraphStyle: { spaceAbove: pt(4), spaceBelow: pt(4) }, fields: "spaceAbove,spaceBelow" } },
      ...emptyQr(doc, cells[1].content[0].startIndex, NATIVE_V4_QR_LABEL_TERMS, imageUri),
    ];
  }
  const candidates = nestedTables([bank]).flatMap(e => e.table.tableRows.flatMap(r => r.tableCells)).filter(c => {
    const p = c.content;
    return p.length === 3 && hasImage(p[0]) && paraText(p[1]).trim() === "Terms & Conditions:" && paraText(p[2]).trim() === "orosvc.com/terms";
  });
  if (candidates.length !== 1) throw new Error("Unexpected existing Terms QR layout.");
  const [image, label, url] = candidates[0].content;
  const at = image.startIndex;
  if (label.startIndex !== at + 2) throw new Error("Unexpected Terms QR paragraph boundaries.");
  return [
    { deleteContentRange: { range: range(doc, label.startIndex, url.endIndex - 1) } },
    { insertText: { location: location(doc, label.startIndex), text: NATIVE_V4_QR_LABEL_TERMS } },
    { deleteContentRange: { range: range(doc, at, at + 1) } },
    qrImage(doc, at, imageUri),
    ...qrStyle(doc, at, NATIVE_V4_QR_LABEL_TERMS),
  ];
}

/** Only the eligible General/Final layouts have a dedicated optional QR cell.
 * A production caller must separately provide a securely delivered QR image;
 * never put the Price List access token in an image URL or a public file.
 */
export function planNativeV4PriceListQr(doc: NativeInvoiceSnapshot, business: InvoiceBusiness,
  plan: Pick<TaxInvoiceQrPlan, "kind" | "showPriceListQr">, imageUri?: string): Request[] {
  if (!plan.showPriceListQr) return [];
  if (!invoiceShowsPriceListQr(plan.kind) || !imageUri) throw new Error("Price List QR is not eligible or the image is missing.");
  const bank = checkShape(doc, business).at(-1)!;
  const payment = nestedTables([bank]).filter(e => e.table.rows === 3 && e.table.columns === 4);
  if (payment.length !== 1) throw new Error("Unexpected optional QR table.");
  const cells = payment[0].table.tableRows[0]?.tableCells;
  const optional = cells?.[2];
  if (!optional?.content.length || !optional.content.every(blank) ||
      !cells[3]?.content.some(e => paraText(e).trim() === NATIVE_V4_QR_LABEL_TERMS)) throw new Error("Unexpected optional QR cell.");
  return emptyQr(doc, optional.content[0].startIndex, NATIVE_V4_QR_LABEL_PRICE_LIST, imageUri);
}

/** Compress only spacer paragraphs. Do not reduce invoice body text size. */
export function planNativeV4Spacing(doc: NativeInvoiceSnapshot, business: InvoiceBusiness, kind: InvoiceKind): Request[] {
  checkShape(doc, business);
  const last = doc.content.at(-1)!.endIndex;
  const out: Request[] = [{ updateDocumentStyle: {
    documentStyle: { marginTop: pt(isStage(kind) ? 36 : 42), marginBottom: pt(isStage(kind) ? 30 : 42) },
    fields: "marginTop,marginBottom",
  } }];
  for (const p of doc.content) {
    if (!blank(p) || p.endIndex >= last) continue;
    const r = range(doc, p.startIndex, p.endIndex);
    out.push(
      { updateParagraphStyle: { range: r, paragraphStyle: { spaceAbove: pt(0), spaceBelow: pt(3), lineSpacing: 100 }, fields: "spaceAbove,spaceBelow,lineSpacing" } },
      { updateTextStyle: { range: r, textStyle: { fontSize: pt(5) }, fields: "fontSize" } },
    );
  }
  return out;
}
