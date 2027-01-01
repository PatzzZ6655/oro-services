import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { ownedDocumentNumbers } from "@/lib/platform/cutover/owned-document-numbers";
import {openN2FinancialScope,readN2QuoteList,openN2ChildFinancialScope,assertN2LegacyFinancialJobWrite,assertN2LegacyFinancialChildWrite} from "@/lib/platform/cutover/n2-financial-view";
import type { Business } from "@/lib/jobs-app/types";
import { quotePlaceholderKeys, quoteReplaceRequests, type QuoteSections, type QuoteTextRequest } from "@/lib/jobs-app/draft-copy";
import { quoteMoneyFields, quotePriceLine } from "@/lib/platform/billing/money";
import { quotePdfLinkProperties } from "@/lib/platform/billing/native-quote-pdf";
import { numberText } from "@/lib/platform/fields";

const notionVersion = "2025-09-03";
const quoteSources: Record<Business, string> = {
  emoro: "6fec0891-4ac2-4d53-a13b-4f3e67d52eee",
  emporo: "ee091037-f9ca-8218-b523-87b16fdf4085",
};

/** Notion's Due Date formula is Issue Date plus 14 days. The quote doc calls that valid until. */
export { quoteValidDays, addCalendarDays, quoteValidUntil } from "@/lib/jobs-app/quote-valid";
import { quoteValidDays, addCalendarDays, quoteValidUntil } from "@/lib/jobs-app/quote-valid";

/** Reads after the first one. The waits add up to about 60 seconds. */
export const quoteDocPollDelaysMs = [1_000, 2_000, 4_000, 7_000, 11_000, 15_000, 20_000];

export function quoteHookEnv(business: Business, pricing: "one" | "two"): string {
  if (business === "emoro") return pricing === "one" ? "MAKE_QUOTE_EMORO_ONE_URL" : "MAKE_QUOTE_EMORO_TWO_URL";
  return pricing === "one" ? "MAKE_QUOTE_EMPORO_ONE_URL" : "MAKE_QUOTE_EMPORO_TWO_URL";
}

export function quoteHookUrl(business: Business, pricing: "one" | "two"): string | null {
  if (neonOnlyOn()) return null;
  const value = process.env[quoteHookEnv(business, pricing)]?.trim() ?? "";
  return value.startsWith("https://") ? value : null;
}

export function quoteCreateEnabled(value = process.env.QUOTE_CREATE_ENABLED): boolean {
  return value === "1";
}

export function quoteIdPrefix(business: Business): string {
  return business === "emoro" ? "EMB_Q_" : "EMP_Q_";
}

/** Emoro's quote property is stored with a trailing space. Emporo's is not. */
export function quotePropertyKey(business: Business): string {
  return business === "emoro" ? "Property " : "Property";
}

export function jobPropertyKey(business: Business): string {
  return business === "emoro" ? "Property" : "Properties (Plumbing)";
}

export { jobAddressKey } from "@/lib/jobs-app/job-address-key";
import { jobAddressKey } from "@/lib/jobs-app/job-address-key";

export function melbourneDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function quoteIssueDate(existing: string, now: Date): string {
  return /^\d{4}-\d{2}-\d{2}/.test(existing) ? existing.slice(0, 10) : melbourneDate(now);
}

export function isIssuedQuoteId(value: string, business: Business): boolean {
  return new RegExp(`^${quoteIdPrefix(business)}\\d{4,}$`).test(value.trim());
}

/** A TEST job keeps an existing real number and otherwise uses the shadow number. It does not ask for the next real id. */
export function quoteIdForCreate(input: { testJob: boolean; action: "fill" | "reuse" | "create"; existingQuoteId: string; business: Business; realNext: string; shadowNumber: string }): string {
  const existing = input.existingQuoteId.trim();
  if (input.testJob) {
    if (input.action === "fill") return existing;
    if (input.action === "reuse" && (isIssuedQuoteId(existing, input.business) || /^TEST_Q_S\d+$/.test(existing))) return existing;
    return input.shadowNumber;
  }
  if (input.action === "fill") return existing;
  if (input.action === "reuse" && isIssuedQuoteId(existing, input.business)) return existing;
  return input.realNext;
}

/**
 * Last number treated as already used. Make may still issue a few real quotes.
 * Emoro's next native quote is never below EMB_Q_0090.
 * Emporo uses EMP_Q_. Twenty past the highest EMP_Q_ number recorded in this app (EMP_Q_0053) is EMP_Q_0073.
 * A higher number already in Notion or Drive still wins.
 */
export const quoteNumberFloors = { emoro: 89, emporo: 72 } as const;

/** Highest EMB_Q_ or EMP_Q_ number already used in titles, file names, or a reserved counter. The floor is included. */
export function highestQuoteSequence(business: Business, texts: readonly string[], sequenceNext = 0): number {
  const pattern = business === "emoro" ? /EMB_Q_(\d+)/gi : /EMP_Q_(\d+)/gi;
  let highest: number = quoteNumberFloors[business];
  for (const text of texts) {
    for (const match of text.matchAll(pattern)) {
      const value = Number(match[1]);
      if (Number.isInteger(value) && value > highest) highest = value;
    }
  }
  const fromSequence = Math.floor(sequenceNext) - 1;
  if (Number.isInteger(fromSequence) && fromSequence > highest) highest = fromSequence;
  return highest;
}

export function nextQuoteId(ids: readonly string[], business: Business, sequenceNext = 0): string {
  const prefix = quoteIdPrefix(business);
  return `${prefix}${String(highestQuoteSequence(business, ids, sequenceNext) + 1).padStart(4, "0")}`;
}

export function notionPageUrl(pageId: string): string {
  return `https://www.notion.so/${pageId.replace(/-/g, "")}`;
}

function titleValue(text: string) {
  return { type: "title", title: [{ type: "text", text: { content: text }, plain_text: text }] };
}

function rollupValue(text: string) {
  return { type: "rollup", rollup: { type: "array", array: [titleValue(text)], function: "show_unique" } };
}

/**
 * The body the four quote buttons already post: data.id is the Notion quote page,
 * and data.properties is the page Make reads. Amounts stay empty.
 * Emoro reads Property (rollup). Emporo reads Property Address (rollup). Both are sent.
 */
/** QUOTE TO: the agency or PM, then the tenant, then the property address. */
export function quoteAddressee(input: { agency?: string; tenant?: string; address?: string }): string {
  const agency = (input.agency ?? "").replace(/\s+/g, " ").trim();
  const tenant = (input.tenant ?? "").replace(/\s+/g, " ").trim();
  const address = (input.address ?? "").replace(/\s+/g, " ").trim();
  return agency || tenant || address;
}

/** An empty name must not wipe the template word. Make replaces customer_name with this text. */
export function quoteCustomerToken(name: string): string {
  return name.trim() || "customer_name";
}

export function quoteDateUpdates(docText: string, previousIssueDate: string, today: string): { from: string; to: string }[] {
  const nextValid = quoteValidUntil(today);
  const pairs: { from: string; to: string }[] = [];
  const add = (from: string, to: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || from === to || pairs.some((pair) => pair.from === from)) return;
    pairs.push({ from, to });
  };
  const previous = previousIssueDate.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(previous)) {
    add(previous, today);
    add(quoteValidUntil(previous), nextValid);
  }
  const dates = [...new Set(docText.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [])];
  for (const date of dates) {
    const plus = quoteValidUntil(date);
    if (date !== today && dates.includes(plus)) add(date, today);
    if (plus !== nextValid && dates.includes(plus) && dates.includes(date)) add(plus, nextValid);
  }
  return pairs;
}

export function blankAmountSentences(text: string): string[] {
  return [...new Set(
    text
      .split(/(?<=[.!?])\s+/)
      .map((sentence) => sentence.trim())
      .filter((sentence) => /exceeding\s+\$\s*(?!\d)/i.test(sentence)),
  )];
}

export function emptyMaterialPhrases(text: string): string[] {
  return [...new Set(text.match(/Supply of\s+as required\.?/gi) ?? [])];
}

/** Make writes these on the copy. A reset template still has the raw words, so the fill path writes them too. */
const quoteHeaderTokens = ["quote_number", "issue_date", "valid_until", "property_address"] as const;

export function quoteHeaderRequests(input: { docText: string; quoteId?: string; issueDate?: string; validUntil?: string; address?: string }): QuoteTextRequest[] {
  const values: Record<(typeof quoteHeaderTokens)[number], string> = {
    quote_number: (input.quoteId ?? "").trim(),
    issue_date: (input.issueDate ?? "").trim(),
    valid_until: (input.validUntil ?? "").trim(),
    property_address: (input.address ?? "").replace(/\s+/g, " ").trim(),
  };
  return quoteHeaderTokens.flatMap((token) => {
    const value = values[token];
    if (!value || !input.docText.includes(token)) return [];
    return [{ replaceAllText: { containsText: { text: token, matchCase: true }, replaceText: value } }];
  });
}

/** Fills the amount tokens. Pricing essays and optional tables stay for Pat to edit. */
export function quoteAmountRequests(docText: string, amountEx: string): QuoteTextRequest[] {
  const money = quoteMoneyFields(amountEx);
  if (!money) return [];
  const pairs: [string, string][] = [
    ["stimated_total", money.ex],
    ["Amount_estimate", money.inc],
    ["{{deposit_amount_inc_gst}}", money.depositInc],
    ["{{final_payment_inc_gst}}", money.finalInc],
  ];
  const requests: QuoteTextRequest[] = pairs.flatMap(([token, value]) => (
    docText.includes(token) ? [{ replaceAllText: { containsText: { text: token, matchCase: true }, replaceText: value } }] : []
  ));
  const price = quotePriceLine(amountEx);
  if (price) requests.push({ replaceAllText: { containsText: { text: "Total: including GST.", matchCase: true }, replaceText: price } });
  return requests;
}

/** The duration line stays for Pat to edit. Clearing {{}} inside it breaks the sentence. */
const durationLine = "{{}}} to {{}} Hours (Est.)";

/** Amounts and scope read back from a generated quote. Missing figures stay blank. Update does not write them back. */
export function quoteFiguresFromText(text: string): { scope: string; amountEx: string; amountInc: string; depositInc: string; finalInc: string; quoteId: string } {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const figure = (label: RegExp, from = 0) => {
    const index = lines.findIndex((line, lineIndex) => lineIndex >= from && label.test(line));
    if (index < 0) return "";
    const onLine = lines[index]?.match(/\$\s*([\d,]+(?:\.\d+)?)/);
    if (onLine) return onLine[1].replace(/,/g, "");
    const next = lines[index + 1]?.match(/\$\s*([\d,]+(?:\.\d+)?)/);
    return next ? next[1].replace(/,/g, "") : "";
  };
  const overview = lines.findIndex((line) => /service overview/i.test(line));
  const stop = lines.findIndex((line, index) => index > overview && /scope of works|inclusions|pricing|estimated total/i.test(line));
  const scope = overview >= 0 ? lines.slice(overview + 1, stop > overview ? stop : overview + 2).join(" ") : "";
  const quoteLine = lines.find((line) => /TEST_Q_S\d+|EMB_Q_\d+|EMP_Q_\d+/.test(line)) ?? "";
  const quoteId = quoteLine.match(/TEST_Q_S\d+|EMB_Q_\d+|EMP_Q_\d+/)?.[0] ?? "";
  return {
    scope,
    amountEx: figure(/estimated total \(excl/i),
    amountInc: figure(/estimated total \(incl/i),
    depositInc: figure(/\bdeposit\b/i),
    finalInc: figure(/final payment/i),
    quoteId,
  };
}

/** Clears unfilled {{tokens}}. Pricing essays, tables, and the duration line stay. */
export function quoteLeftoverPlaceholderRequests(docText: string): QuoteTextRequest[] {
  const requests: QuoteTextRequest[] = [];
  const seen = new Set<string>();
  const add = (text: string) => {
    if (!text || seen.has(text) || !docText.includes(text) || durationLine.includes(text)) return;
    seen.add(text);
    requests.push({ replaceAllText: { containsText: { text, matchCase: true }, replaceText: "" } });
  };
  for (const match of docText.matchAll(/\{\{[^{}]*\}\}/g)) add(match[0]);
  return requests;
}

type DocRange = { startIndex: number; endIndex: number };

type EmptyBullet = { startIndex: number; endIndex: number; keepTrailingNewline: boolean };

function paragraphText(paragraph: { elements?: { textRun?: { content?: unknown } }[] }): string {
  return (paragraph.elements ?? []).map((element) => (typeof element.textRun?.content === "string" ? element.textRun.content : "")).join("");
}

/** A leftover scope bullet is ":" because the bold title and the colon are separate runs. */
function emptyBulletText(text: string): boolean {
  const line = text.endsWith("\n") ? text.slice(0, -1) : text;
  return /^[\s:.\-–—]*$/.test(line);
}

function walkDocElements(elements: unknown[] | undefined, hits: EmptyBullet[], protectLastNewline: boolean): void {
  if (!Array.isArray(elements)) return;
  elements.forEach((element, index) => {
    if (!element || typeof element !== "object") return;
    const row = element as {
      startIndex?: unknown;
      endIndex?: unknown;
      paragraph?: { elements?: { textRun?: { content?: unknown } }[]; bullet?: unknown };
      table?: { tableRows?: { tableCells?: { content?: unknown[] }[] }[] };
    };
    const paragraph = row.paragraph;
    if (paragraph?.bullet && typeof row.startIndex === "number" && typeof row.endIndex === "number" && row.endIndex > row.startIndex) {
      if (emptyBulletText(paragraphText(paragraph))) {
        hits.push({
          startIndex: row.startIndex,
          endIndex: row.endIndex,
          keepTrailingNewline: protectLastNewline && index === elements.length - 1,
        });
      }
    }
    for (const tableRow of row.table?.tableRows ?? []) {
      for (const cell of tableRow.tableCells ?? []) walkDocElements(cell.content, hits, true);
    }
  });
}

export type QuoteBulletRequest =
  | { deleteContentRange: { range: DocRange } }
  | { deleteParagraphBullets: { range: DocRange } };

function requestStart(request: QuoteBulletRequest): number {
  return "deleteContentRange" in request ? request.deleteContentRange.range.startIndex : request.deleteParagraphBullets.range.startIndex;
}

/**
 * Empty list items stay after a placeholder is cleared. Delete the paragraph.
 * A table cell has to keep its final newline, so the last bullet loses its marker and its text instead.
 */
export type QuoteRepairRequest =
  | QuoteTextRequest
  | QuoteBulletRequest
  | { deleteTableRow: { tableCellLocation: { tableStartLocation: { index: number }; rowIndex: number; columnIndex: number } } }
  | { insertText: { location: { index: number }; text: string } };

type CellSpan = { text: string; start: number; end: number };

function cellSpan(cell: { content?: unknown[] }): CellSpan | null {
  const content = cell.content;
  if (!Array.isArray(content) || content.length === 0) return null;
  const first = content[0] as { startIndex?: unknown; paragraph?: { elements?: { textRun?: { content?: unknown } }[] } };
  const last = content[content.length - 1] as { endIndex?: unknown };
  if (typeof first.startIndex !== "number" || typeof last.endIndex !== "number" || last.endIndex <= first.startIndex) return null;
  const text = content.map((element) => {
    const paragraph = element && typeof element === "object" ? (element as { paragraph?: { elements?: { textRun?: { content?: unknown } }[] } }).paragraph : undefined;
    return paragraph ? paragraphText(paragraph) : "";
  }).join("");
  return { text, start: first.startIndex, end: last.endIndex };
}

function shownCell(text: string): string {
  return text.replace(/\n+$/g, "").trim();
}

/**
 * Real one-price quotes (EMB_Q_0063, EMB_Q_0056) print the incl-GST figure and do not leave an Estimated Duration label.
 * Make clears Amount_estimate when the inc-GST formula is empty, so the cell can already be a bare $.
 */
export function quoteLayoutRepairRequests(doc: unknown, amountEx: string): QuoteRepairRequest[] {
  const money = quoteMoneyFields(amountEx);
  const body = doc && typeof doc === "object" ? (doc as { body?: { content?: unknown[] } }).body : undefined;
  const elements = body?.content;
  const requests: QuoteRepairRequest[] = [];
  if (!Array.isArray(elements)) return requests;
  for (const element of elements) {
    if (!element || typeof element !== "object") continue;
    const table = element as { startIndex?: unknown; table?: { tableRows?: { tableCells?: { content?: unknown[] }[] }[] } };
    const tableStart = table.startIndex;
    if (!table.table?.tableRows || typeof tableStart !== "number") continue;
    table.table.tableRows.forEach((row, rowIndex) => {
      const cells = (row.tableCells ?? []).flatMap((cell) => {
        const span = cellSpan(cell);
        return span ? [span] : [];
      });
      const visible = cells.map((cell) => shownCell(cell.text));
      if (visible.some((text) => /estimated duration/i.test(text))) {
        const value = visible.find((text) => !/estimated duration/i.test(text)) ?? "";
        const cleaned = value.replace("{{}}} to {{}} Hours (Est.)", "").replace(/\{\{[^{}]*\}\}/g, "").trim();
        if (!cleaned) {
          requests.push({
            deleteTableRow: {
              tableCellLocation: {
                tableStartLocation: { index: tableStart },
                rowIndex,
                columnIndex: 0,
              },
            },
          });
        }
      }
      if (!money) return;
      const label = visible.some((text) => /estimated total \(incl\. gst\)/i.test(text));
      const amountCell = [...cells].reverse().find((cell, index) => {
        const shown = shownCell(cell.text);
        const at = cells.length - 1 - index;
        return !/estimated total \(incl\. gst\)/i.test(visible[at] ?? "") && (shown === "" || /^\$/.test(shown) || /amount_estimate/i.test(shown));
      });
      if (!label || !amountCell || shownCell(amountCell.text).includes(money.inc)) return;
      if (amountCell.end - amountCell.start > 1) {
        requests.push({ deleteContentRange: { range: { startIndex: amountCell.start, endIndex: amountCell.end - 1 } } });
      }
      requests.push({ insertText: { location: { index: amountCell.start }, text: `$ ${money.inc}` } });
    });
  }
  const price = quotePriceLine(amountEx);
  if (price) {
    const seen = new Set<string>();
    for (const match of googleDocPlainText(doc).matchAll(/Total:\s+including GST\./g)) {
      const text = match[0];
      if (!text || text === price || seen.has(text)) continue;
      seen.add(text);
      requests.push({ replaceAllText: { containsText: { text, matchCase: true }, replaceText: price } });
    }
  }
  return requests;
}

export function emptyBulletRequests(doc: unknown): QuoteBulletRequest[] {
  const body = doc && typeof doc === "object" ? (doc as { body?: { content?: unknown[] } }).body : undefined;
  const hits: EmptyBullet[] = [];
  walkDocElements(body?.content, hits, true);
  const requests: QuoteBulletRequest[] = [];
  for (const hit of hits) {
    if (!hit.keepTrailingNewline) {
      requests.push({ deleteContentRange: { range: { startIndex: hit.startIndex, endIndex: hit.endIndex } } });
      continue;
    }
    requests.push({ deleteParagraphBullets: { range: { startIndex: hit.startIndex, endIndex: hit.endIndex } } });
    if (hit.endIndex - hit.startIndex > 1) {
      requests.push({ deleteContentRange: { range: { startIndex: hit.startIndex, endIndex: hit.endIndex - 1 } } });
    }
  }
  return requests.sort((left, right) => requestStart(right) - requestStart(left));
}

export function quoteCopyFixRequests(input: { docText: string; previousIssueDate?: string; today: string; addressee?: string }): QuoteTextRequest[] {
  const requests: QuoteTextRequest[] = [];
  const addressee = (input.addressee ?? "").trim();
  if (addressee) {
    requests.push({ replaceAllText: { containsText: { text: "customer_name", matchCase: true }, replaceText: addressee } });
  }
  for (const pair of quoteDateUpdates(input.docText, input.previousIssueDate ?? "", input.today)) {
    requests.push({ replaceAllText: { containsText: { text: pair.from, matchCase: true }, replaceText: pair.to } });
  }
  for (const phrase of emptyMaterialPhrases(input.docText)) {
    requests.push({ replaceAllText: { containsText: { text: phrase, matchCase: false }, replaceText: "" } });
  }
  for (const sentence of blankAmountSentences(input.docText)) {
    requests.push({ replaceAllText: { containsText: { text: sentence, matchCase: true }, replaceText: "" } });
  }
  return requests;
}

function notionNumber(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Make copies Amount_estimate from this formula. A null clears the incl-GST cell down to a bare $. */
function hookIncGst(quotedAmount: number | null | undefined): number | null {
  const ex = notionNumber(quotedAmount);
  if (ex === null) return null;
  const money = quoteMoneyFields(String(ex));
  if (!money) return null;
  const inc = Number(money.inc.replace(/,/g, ""));
  return Number.isFinite(inc) ? inc : null;
}

export function quoteHookBody(input: { pageId: string; quoteId: string; customer: string; address: string; issueDate: string; validUntil: string; quotedAmount?: number | null; optionA?: number | null; optionB?: number | null }): Record<string, unknown> {
  return {
    data: {
      object: "page",
      id: input.pageId,
      properties: {
        "Quote ID": titleValue(input.quoteId),
        "Customer Name (rollup)": rollupValue(quoteCustomerToken(input.customer)),
        "Property (rollup)": rollupValue(input.address),
        "Property Address (rollup)": rollupValue(input.address),
        "Issue Date": { type: "date", date: { start: input.issueDate, end: null, time_zone: null } },
        "Due Date": { type: "formula", formula: { type: "date", date: { start: input.validUntil, end: null, time_zone: null } } },
        "Quoted Amount": { type: "number", number: notionNumber(input.quotedAmount) },
        "Quoted Amount (inc GST)": { type: "formula", formula: { type: "number", number: hookIncGst(input.quotedAmount) } },
        "Standard Increase Allowance (Number)": { type: "formula", formula: { type: "string", string: null, number: null } },
        "Option A Min": { type: "number", number: notionNumber(input.optionA) },
        "Option A Max": { type: "number", number: notionNumber(input.optionA) },
        "Option B Min": { type: "number", number: notionNumber(input.optionB) },
        "Option B Max": { type: "number", number: notionNumber(input.optionB) },
      },
    },
  };
}

export function quotePlaceholderValues(sections: QuoteSections): Record<(typeof quotePlaceholderKeys)[number], string> {
  return {
    service_overview: sections.serviceOverview,
    work_item_1_title: sections.workItems[0]?.title ?? "",
    work_item_1_desc: sections.workItems[0]?.desc ?? "",
    work_item_2_title: sections.workItems[1]?.title ?? "",
    work_item_2_desc: sections.workItems[1]?.desc ?? "",
    work_item_3_title: sections.workItems[2]?.title ?? "",
    work_item_3_desc: sections.workItems[2]?.desc ?? "",
    main_materials: sections.materials,
    job_specific_note_1: sections.notes[0] ?? "",
    job_specific_note_2: sections.notes[1] ?? "",
    job_specific_note_3: sections.notes[2] ?? "",
  };
}

function notionHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion };
}

function notionToken(): string {
  return process.env.NOTION_TOKEN?.trim() ?? "";
}

function plain(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { rich_text?: { plain_text?: string }[]; title?: { plain_text?: string }[] };
  return (row.rich_text ?? row.title ?? []).map((part) => part.plain_text ?? "").join("").trim();
}

function notionUrl(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const url = (value as { url?: unknown }).url;
  return typeof url === "string" ? url.trim() : "";
}

function pdfLink(pdfId: string, url: string): string {
  const id = pdfId.trim();
  if (id) return `https://drive.google.com/file/d/${id}/view`;
  return url.trim();
}

function pageTitle(properties: Record<string, unknown>): string {
  for (const value of Object.values(properties)) {
    if (!value || typeof value !== "object" || !Array.isArray((value as { title?: unknown }).title)) continue;
    const text = plain(value);
    if (text) return text;
  }
  return "";
}

function selectName(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const name = (value as { select?: { name?: string } }).select?.name;
  return typeof name === "string" ? name : "";
}

function dateStart(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const start = (value as { date?: { start?: string } }).date?.start;
  return typeof start === "string" ? start.slice(0, 10) : "";
}

function relationIds(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const relation = (value as { relation?: unknown }).relation;
  if (!Array.isArray(relation)) return [];
  return relation.flatMap((item) => (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string" ? [(item as { id: string }).id] : []));
}

function rollupTitle(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const array = (value as { rollup?: { array?: unknown[] } }).rollup?.array;
  if (!Array.isArray(array)) return "";
  return array.map((item) => plain(item)).filter(Boolean).join(", ");
}

export type JobQuoteContext = {
  customerId: string;
  propertyId: string;
  customerName: string;
  address: string;
  description: string;
};

export async function readJobQuoteContext(business: Business, jobId: string, fetchImpl: typeof fetch): Promise<JobQuoteContext | null> {
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(jobId)) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return null;
    const rows = await opened.query<{ customer_id: string | null; property_id: string | null; address: string | null; description: string | null; customer_name: string | null }>(
      `SELECT j.customer_id, j.property_id, j.address, j.description, c.name AS customer_name
       FROM platform.jobs j
       LEFT JOIN platform.contacts c ON c.notion_id = j.customer_id
       WHERE replace(j.notion_id, '-', '') = replace($1, '-', '')
       LIMIT 1`,
      [jobId],
    ).catch(() => []);
    const row = rows[0];
    if (!row) return null;
    return {
      customerId: row.customer_id ?? "",
      propertyId: row.property_id ?? "",
      customerName: row.customer_name ?? "",
      address: row.address ?? "",
      description: row.description ?? "",
    };
  }
  const token = notionToken();
  if (!token) return null;
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${jobId}`, {
    headers: notionHeaders(token),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return null;
  const json = (await response.json()) as { properties?: Record<string, unknown> };
  const properties = json.properties ?? {};
  const customerId = relationIds(properties.Customer)[0] ?? "";
  const propertyId = relationIds(properties[jobPropertyKey(business)])[0] ?? "";
  let customerName = "";
  if (customerId) {
    const customer = await fetchImpl(`https://api.notion.com/v1/pages/${customerId}`, {
      headers: notionHeaders(token),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (customer.ok) {
      const body = (await customer.json()) as { properties?: Record<string, unknown> };
      const fields = body.properties ?? {};
      customerName = plain(fields.Customer) || plain(fields.Name) || pageTitle(fields);
    }
  }
  return {
    customerId,
    propertyId,
    customerName,
    address: rollupTitle(properties[jobAddressKey(business)]),
    description: plain(properties["Job Description"]),
  };
}

export type StoredQuote = { pageId: string; quoteId: string; docId: string; doc1?: string; doc2?: string; pdfUrl?: string; pdf1Url?: string; pdf2Url?: string; moved1?: boolean; moved2?: boolean; aftercareDocId?: string; aftercarePdfUrl?: string; fenceDocId?: string; fencePdfUrl?: string; issueDate: string; status: string; quotedEx?: string };

export function chooseQuotePage(pages: readonly StoredQuote[]): { action: "exists"; page: StoredQuote } | { action: "reuse"; page: StoredQuote } | { action: "create" } {
  const withDoc = pages.find((page) => page.docId);
  if (withDoc) return { action: "exists", page: withDoc };
  const draft = pages.find((page) => page.status === "Draft");
  if (draft) return { action: "reuse", page: draft };
  return { action: "create" };
}

/** A Draft whose Doc still has {{...}} wording is filled in place. A filled Doc is left alone. A TEST job always starts a new quote. */
export function planQuoteCreate(pages: readonly StoredQuote[], draftPlaceholdersOpen: boolean, testJob = false): { action: "fill" | "exists" | "reuse"; page: StoredQuote } | { action: "create" } {
  if (testJob) return { action: "create" };
  const draftWithDoc = pages.find((page) => page.status === "Draft" && page.docId);
  if (draftWithDoc && draftPlaceholdersOpen) return { action: "fill", page: draftWithDoc };
  const withDoc = pages.find((page) => page.docId);
  if (withDoc) return { action: "exists", page: withDoc };
  const draft = pages.find((page) => page.status === "Draft");
  if (draft) return { action: "reuse", page: draft };
  return { action: "create" };
}

export function redactGoogleBody(body: string): string {
  return body
    .replace(/("(?:access_token|refresh_token|id_token|client_secret)"\s*:\s*")[^"]*"/gi, '$1[redacted]"')
    .replace(/ya29\.[A-Za-z0-9._\-]+/g, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .slice(0, 500);
}

export function googleErrorStatus(body: string): string {
  try {
    const json = JSON.parse(body) as { error?: unknown };
    if (typeof json.error === "string") return json.error.slice(0, 80);
    if (json.error && typeof json.error === "object") {
      const status = (json.error as { status?: unknown }).status;
      if (typeof status === "string") return status.slice(0, 80);
    }
  } catch {
    return "";
  }
  return "";
}

export function quoteWordingError(status: number, body: string): string {
  const googleStatus = googleErrorStatus(body);
  const reason = [String(status), googleStatus].filter(Boolean).join(" ");
  return `The quote wording could not be written. Google returned ${reason}.`;
}

export function googleDocPlainText(doc: unknown): string {
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const row = node as { textRun?: { content?: unknown } };
    if (typeof row.textRun?.content === "string") parts.push(row.textRun.content);
    for (const [key, value] of Object.entries(row)) {
      if (key === "textRun") continue;
      walk(value);
    }
  };
  walk(doc);
  return parts.join("");
}

export function docTextHasQuotePlaceholders(text: string): boolean {
  return quotePlaceholderKeys.some((key) => text.includes(`{{${key}}}`));
}

async function queryQuotes(business: Business, body: Record<string, unknown>, fetchImpl: typeof fetch): Promise<{ results: { id?: string; properties?: Record<string, unknown> }[]; hasMore: boolean; cursor: string }> {
  const token = notionToken();
  if (!token) throw new Error("Quotes aren't set up yet.");
  const response = await fetchImpl(`https://api.notion.com/v1/data_sources/${quoteSources[business]}/query`, {
    method: "POST",
    headers: notionHeaders(token),
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The quote list could not be read.");
  const json = (await response.json()) as { results?: { id?: string; properties?: Record<string, unknown> }[]; has_more?: boolean; next_cursor?: string | null };
  return { results: json.results ?? [], hasMore: json.has_more === true && Boolean(json.next_cursor), cursor: json.next_cursor ?? "" };
}

export async function listQuoteIds(business: Business, fetchImpl: typeof fetch): Promise<string[]> {
  if (neonOnlyOn()) {
    const {openBillingQuery}=await import("@/lib/platform/billing/quote-store");
    const {testBranchId}=await import("@/lib/platform/automations/types");
    const opened=await openBillingQuery().catch(()=>null);
    if(!opened||opened.branch!==testBranchId)throw Error("The quote numbers could not be verified.");
    return ownedDocumentNumbers(opened.query,business,"quote");
  }
  const ids: string[] = [];
  let cursor = "";
  for (let page = 0; page < 20; page += 1) {
    const body: Record<string, unknown> = {
      filter: { property: "Quote ID", title: { starts_with: quoteIdPrefix(business) } },
      page_size: 100,
    };
    if (cursor) body.start_cursor = cursor;
    const listed = await queryQuotes(business, body, fetchImpl);
    for (const row of listed.results) ids.push(plain(row.properties?.["Quote ID"]));
    if (!listed.hasMore) break;
    cursor = listed.cursor;
  }
  return ids;
}

function relationNeedles(jobPageId: string): string[] {
  const trimmed = jobPageId.trim();
  const compact = trimmed.replace(/-/g, "").toLowerCase();
  const dashed = /^[0-9a-f]{32}$/.test(compact)
    ? `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`
    : trimmed;
  return [...new Set([dashed, compact, trimmed].filter(Boolean))];
}

function samePage(left: string, right: string): boolean {
  return left.replace(/-/g, "").toLowerCase() === right.replace(/-/g, "").toLowerCase();
}

function quoteFromRow(row: { id?: string; properties?: Record<string, unknown> }): StoredQuote | null {
  if (!row.id) return null;
  const properties = row.properties ?? {};
  return {
    pageId: row.id,
    quoteId: plain(properties["Quote ID"]),
    docId: plain(properties["Google Doc ID"]),
    doc1: plain(properties["Doc ID (Variation 1)"]),
    doc2: plain(properties["Doc ID (Variation 2)"]),
    pdfUrl: pdfLink(plain(properties["PDF ID"]), notionUrl(properties["URL (Quote)"])),
    pdf1Url: pdfLink(plain(properties["PDF ID (Variation 1)"]), notionUrl(properties["URL (Variation 1)"])),
    pdf2Url: pdfLink(plain(properties["PDF ID (Variation 2)"]), notionUrl(properties["URL (Variation 2)"])),
    moved1: Boolean(properties["PDF Moved (Variation 1)"] && typeof properties["PDF Moved (Variation 1)"] === "object" && (properties["PDF Moved (Variation 1)"] as { checkbox?: unknown }).checkbox === true),
    moved2: Boolean(properties["PDF Moved (Variation 2)"] && typeof properties["PDF Moved (Variation 2)"] === "object" && (properties["PDF Moved (Variation 2)"] as { checkbox?: unknown }).checkbox === true),
    aftercareDocId: plain(properties["Doc ID (Aftercare)"]),
    aftercarePdfUrl: pdfLink(plain(properties["PDF (Aftercare)"]), notionUrl(properties["URL (Aftercare)"])),
    issueDate: dateStart(properties["Issue Date"]),
    status: selectName(properties.Status),
    quotedEx: numberText(properties["Quoted Amount"]),
  };
}

function jobRelationIds(properties: Record<string, unknown>): string[] {
  const relation = properties.Job;
  if (!relation || typeof relation !== "object") return [];
  const rows = (relation as { relation?: { id?: string }[] }).relation;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((item) => (typeof item.id === "string" ? [item.id] : []));
}

async function quotesForRelation(business: Business, jobPageId: string, fetchImpl: typeof fetch): Promise<StoredQuote[]> {
  const found: StoredQuote[] = [];
  let cursor = "";
  for (let page = 0; page < 5; page += 1) {
    const body: Record<string, unknown> = {
      filter: { property: "Job", relation: { contains: jobPageId } },
      sorts: [{ timestamp: "created_time", direction: "descending" }],
      page_size: 20,
    };
    if (cursor) body.start_cursor = cursor;
    const listed = await queryQuotes(business, body, fetchImpl);
    for (const row of listed.results) {
      const quote = quoteFromRow(row);
      if (quote) found.push(quote);
    }
    if (!listed.hasMore) break;
    cursor = listed.cursor;
  }
  return found;
}

/** Newest quotes whose Job relation matches, when the filtered query misses the link. */
async function recentQuotesForJob(business: Business, jobPageId: string, fetchImpl: typeof fetch): Promise<StoredQuote[]> {
  const needles = relationNeedles(jobPageId);
  const found: StoredQuote[] = [];
  let cursor = "";
  for (let page = 0; page < 3; page += 1) {
    const body: Record<string, unknown> = { page_size: 100, sorts: [{ timestamp: "created_time", direction: "descending" }] };
    if (cursor) body.start_cursor = cursor;
    const listed = await queryQuotes(business, body, fetchImpl);
    for (const row of listed.results) {
      const linked = jobRelationIds(row.properties ?? {}).some((id) => needles.some((needle) => samePage(id, needle)));
      const quote = linked ? quoteFromRow(row) : null;
      if (quote) found.push(quote);
    }
    if (!listed.hasMore) break;
    cursor = listed.cursor;
  }
  return found;
}

export async function findJobQuotes(business: Business, jobPageId: string, fetchImpl: typeof fetch): Promise<StoredQuote[]> {
  const scoped=await openN2FinancialScope({business,jobId:jobPageId});
  if(scoped)return (await readN2QuoteList(scoped)).map(row=>({...row,quotedEx:row.amountEx}));
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(jobPageId)) {
    const strict=neonOnlyOn();
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) {if(strict)throw Error("Owned quote database unavailable");return [];}
    if(strict){
      const {testBranchId}=await import("@/lib/platform/automations/types");
      if(opened.branch!==testBranchId)throw Error("Owned quote database identity unavailable");
      const {resolveN1Owner}=await import("@/lib/platform/cutover/n1-ownership");
      const owner=await resolveN1Owner({jobId:jobPageId,business,query:opened.query,mode:"read"});
      if(owner.source!=="neon"||owner.id.replace(/-/g,"")!==jobPageId.replace(/-/g,""))throw Error("Owned quote job identity unavailable");
    }
    const rows = await opened.query<{ notion_id: string; quote_number: string; status: string | null; issue_date: string | null; quoted_amount_ex_gst: string | number | null }>(
      `SELECT notion_id, quote_number, status, issue_date, quoted_amount_ex_gst
       FROM platform.quotes
       WHERE business = $1 AND replace(coalesce(job_id, ''), '-', '') = replace($2, '-', '')`,
      [business, jobPageId],
    ).catch(error => {if(strict)throw error;return [];});
    const files = await opened.query<{ parent_id: string; label: string; external_id: string | null; url: string | null }>(
      `SELECT parent_id, label, external_id, url FROM platform.documents WHERE parent_kind = 'quote'`,
    ).catch(error => {if(strict)throw error;return [];});
    const listed = rows.map((row) => {
      const mine = files.filter((file) => file.parent_id.replace(/-/g, "") === row.notion_id.replace(/-/g, ""));
      const doc = mine.find((file) => file.label === "quote_doc");
      const pdf = mine.find((file) => file.label === "quote_pdf" || file.label === "quote_url");
      const pdfId = (pdf?.external_id ?? "").trim();
      const side = (docLabel: string, pdfLabel: string, urlLabel: string) => {
        const sideDoc = mine.find((file) => file.label === docLabel);
        const sidePdf = mine.find((file) => file.label === pdfLabel);
        const sideUrl = mine.find((file) => file.label === urlLabel);
        return {
          docId: (sideDoc?.external_id ?? "").trim(),
          pdfUrl: pdfLink((sidePdf?.external_id ?? "").trim(), (sideUrl?.url ?? sidePdf?.url ?? "").trim()),
        };
      };
      const variation1 = side("variation_1_doc", "variation_1_pdf", "variation_1_url");
      const variation2 = side("variation_2_doc", "variation_2_pdf", "variation_2_url");
      const aftercare = side("aftercare_doc", "aftercare_pdf", "aftercare_url");
      const fence = side("fence_doc", "fence_pdf", "fence_url");
      return {
        pageId: row.notion_id,
        quoteId: row.quote_number,
        docId: (doc?.external_id ?? "").trim(),
        pdfUrl: (pdf?.url ?? "").trim() || (pdfId ? `https://drive.google.com/file/d/${pdfId}/view` : ""),
        doc1: variation1.docId,
        doc2: variation2.docId,
        pdf1Url: variation1.pdfUrl,
        pdf2Url: variation2.pdfUrl,
        moved1: false,
        moved2: false,
        aftercareDocId: aftercare.docId,
        aftercarePdfUrl: aftercare.pdfUrl,
        fenceDocId: fence.docId,
        fencePdfUrl: fence.pdfUrl,
        issueDate: (row.issue_date ?? "").slice(0, 10),
        status: row.status ?? "",
        quotedEx: row.quoted_amount_ex_gst == null ? "" : String(row.quoted_amount_ex_gst),
      };
    });
    if (neonOnlyOn()) return listed;
    const notion = await recentQuotesForJob(business, jobPageId, fetchImpl).catch(() => []);
    return listed.map((row) => {
      const match = notion.find((item) => item.quoteId.trim().toLowerCase() === row.quoteId.trim().toLowerCase());
      return {
        ...row,
        docId: row.docId || match?.docId || "",
        pdfUrl: row.pdfUrl || match?.pdfUrl || "",
        doc1: row.doc1 || match?.doc1 || "",
        doc2: row.doc2 || match?.doc2 || "",
        pdf1Url: row.pdf1Url || match?.pdf1Url || "",
        pdf2Url: row.pdf2Url || match?.pdf2Url || "",
        moved1: row.moved1 || match?.moved1,
        moved2: row.moved2 || match?.moved2,
        status: row.status || match?.status || "",
        aftercareDocId: row.aftercareDocId || match?.aftercareDocId || "",
        aftercarePdfUrl: row.aftercarePdfUrl || match?.aftercarePdfUrl || "",
      };
    });
  }
  if (neonOnlyOn()) throw Error("The owned quote list could not be verified.");
  for (const id of relationNeedles(jobPageId)) {
    try {
      const found = await quotesForRelation(business, id, fetchImpl);
      if (found.length > 0) return found;
    } catch {
      /* The other id form, then the recent scan, still run. */
    }
  }
  return recentQuotesForJob(business, jobPageId, fetchImpl);
}

function quotePageProperties(input: { business: Business; jobPageId: string; quoteId: string; pricing: "one" | "two"; issueDate: string; customerId: string; propertyId: string; quotedAmount?: number | null; optionA?: number | null; optionB?: number | null }): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    "Quote ID": { title: [{ text: { content: input.quoteId } }] },
    "Issue Date": { date: { start: input.issueDate } },
    "Pricing Type": { select: { name: input.pricing === "one" ? "One price" : "Two options" } },
    Status: { select: { name: "Draft" } },
    Job: { relation: [{ id: input.jobPageId }] },
    "Quoted Amount": { number: notionNumber(input.quotedAmount) },
    "Option A Min": { number: notionNumber(input.optionA) },
    "Option A Max": { number: notionNumber(input.optionA) },
    "Option B Min": { number: notionNumber(input.optionB) },
    "Option B Max": { number: notionNumber(input.optionB) },
  };
  if (input.customerId) properties.Customer = { relation: [{ id: input.customerId }] };
  if (input.propertyId) properties[quotePropertyKey(input.business)] = { relation: [{ id: input.propertyId }] };
  return properties;
}

export async function createQuotePage(
  input: { business: Business; jobPageId: string; quoteId: string; pricing: "one" | "two"; issueDate: string; customerId: string; propertyId: string; quotedAmount?: number | null; optionA?: number | null; optionB?: number | null },
  fetchImpl: typeof fetch,
): Promise<string> {
  await assertN2LegacyFinancialJobWrite({jobId:input.jobPageId,business:input.business});
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(input.jobPageId)) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) throw new Error("The quote page could not be created.");
    const pageId = crypto.randomUUID();
    await opened.query(
      `INSERT INTO platform.quotes (notion_id, business, quote_number, job_id, customer_id, property_id, status, issue_date, quoted_amount_ex_gst)
       VALUES ($1, $2, $3, $4, $5, $6, 'Draft', $7, $8)`,
      [pageId, input.business, input.quoteId, input.jobPageId, input.customerId || null, input.propertyId || null, input.issueDate, input.quotedAmount ?? null],
    );
    await enqueueNotionBackup({
      kind: "quote",
      business: input.business,
      notionId: pageId,
      payload: {
        create: { dataSourceId: quoteSources[input.business], localId: pageId, properties: quotePageProperties(input) },
        number: input.quoteId,
      },
      subject: { number: input.quoteId },
      query: opened.query,
    });
    return pageId;
  }
  const token = notionToken();
  if (!token) throw new Error("Quotes aren't set up yet.");
  const response = await fetchImpl("https://api.notion.com/v1/pages", {
    method: "POST",
    headers: notionHeaders(token),
    body: JSON.stringify({
      parent: { type: "data_source_id", data_source_id: quoteSources[input.business] },
      properties: quotePageProperties(input),
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The quote page could not be created.");
  const json = (await response.json()) as { id?: string };
  if (!json.id) throw new Error("The quote page could not be created.");
  return json.id;
}

export async function updateQuotePage(
  input: { business: Business; pageId: string; jobPageId: string; quoteId: string; pricing: "one" | "two"; issueDate: string; customerId: string; propertyId: string; quotedAmount?: number | null; optionA?: number | null; optionB?: number | null },
  fetchImpl: typeof fetch,
): Promise<void> {
  await assertN2LegacyFinancialJobWrite({jobId:input.jobPageId,business:input.business});
  await assertN2LegacyFinancialChildWrite({kind:"quote",pageId:input.pageId,jobId:input.jobPageId,business:input.business,fetchImpl});
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(input.jobPageId)) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) throw new Error("The quote page could not be updated.");
    await opened.query(
      `UPDATE platform.quotes SET quote_number = $2, issue_date = $3, quoted_amount_ex_gst = $4 WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')`,
      [input.pageId, input.quoteId, input.issueDate, input.quotedAmount ?? null],
    );
    await enqueueNotionBackup({
      kind: "quote",
      business: input.business,
      notionId: input.pageId,
      payload: { properties: quotePageProperties(input), number: input.quoteId },
      subject: { number: input.quoteId },
      query: opened.query,
    });
    return;
  }
  const token = notionToken();
  if (!token) throw new Error("Quotes aren't set up yet.");
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${input.pageId}`, {
    method: "PATCH",
    headers: notionHeaders(token),
    body: JSON.stringify({ properties: quotePageProperties(input) }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The quote page could not be updated.");
}

export async function writeQuoteDocId(pageId: string, docId: string, fetchImpl: typeof fetch): Promise<void> {
  const token = notionToken();
  const wrote = await patchQuote(pageId, { "Google Doc ID": { rich_text: [{ text: { content: docId } }] } }, fetchImpl, token);
  if (!wrote) throw new Error("The quote document id could not be saved.");
}

/** Writes the PDF id, URL, and filing status. A refused status still keeps the file fields. */
export async function saveQuotePdfLink(pageId: string, fileId: string, url: string, fetchImpl: typeof fetch, filing?: { status?: string; issueDate?: string } | null): Promise<boolean> {
  const token = notionToken();
  if (!token || !pageId.trim() || !fileId.trim()) return false;
  const full = quotePdfLinkProperties(null, fileId, url, filing);
  const wrote = await patchQuote(pageId, full, fetchImpl, token);
  if (wrote || !filing) return wrote;
  return patchQuote(pageId, quotePdfLinkProperties(null, fileId, url, null), fetchImpl, token);
}

async function patchQuote(pageId: string, properties: Record<string, unknown>, fetchImpl: typeof fetch, token: string): Promise<boolean> {
  await assertN2LegacyFinancialChildWrite({kind:"quote",pageId,fetchImpl,token});
  const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
  const opened = await openBillingQuery().catch(() => null);
  if (opened) {
    const rows = await opened.query<{ job_id: string | null; business: string | null; quote_number: string | null }>(
      `SELECT job_id, business, quote_number FROM platform.quotes WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '') LIMIT 1`,
      [pageId],
    ).catch(() => []);
    const jobId = rows[0]?.job_id ?? "";
    const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
    if (jobId && await neonOwnsJobId(jobId)) {
      const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
      const status = typeof (properties.Status as { select?: { name?: string } } | undefined)?.select?.name === "string"
        ? (properties.Status as { select: { name: string } }).select.name
        : "";
      if (status) {
        await opened.query(
          `UPDATE platform.quotes SET status = $2 WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')`,
          [pageId, status],
        ).catch(() => undefined);
      }
      await enqueueNotionBackup({
        kind: "quote",
        business: rows[0]?.business ?? "",
        notionId: pageId,
        payload: { properties, number: rows[0]?.quote_number ?? "" },
        subject: { number: rows[0]?.quote_number ?? "" },
        query: opened.query,
      });
      return true;
    }
  }
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "PATCH",
    headers: notionHeaders(token),
    body: JSON.stringify({ properties }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
}

export async function readQuoteDocId(pageId: string, fetchImpl: typeof fetch): Promise<string> {
  const scope=await openN2ChildFinancialScope({kind:"quote",pageId,fetchImpl});if(scope){const rows=await readN2QuoteList(scope);const id=pageId.replace(/-/g,"").toLowerCase();return rows.find(row=>row.pageId.replace(/-/g,"").toLowerCase()===id)?.docId??""}
  const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
  const opened = await openBillingQuery().catch(() => null);
  if (opened) {
    const quotes = await opened.query<{ job_id: string | null }>(
      `SELECT job_id FROM platform.quotes WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '') LIMIT 1`,
      [pageId],
    ).catch(() => []);
    const jobId = quotes[0]?.job_id ?? "";
    const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
    if (jobId && await neonOwnsJobId(jobId)) {
      const docs = await opened.query<{ external_id: string | null }>(
        `SELECT external_id FROM platform.documents WHERE parent_kind = 'quote' AND (parent_id = $1 OR replace(parent_id, '-', '') = replace($1, '-', '')) LIMIT 1`,
        [pageId],
      ).catch(() => []);
      return docs[0]?.external_id ?? "";
    }
  }
  const token = notionToken();
  if (!token) return "";
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, {
    headers: notionHeaders(token),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return "";
  const json = (await response.json()) as { properties?: Record<string, unknown> };
  return plain(json.properties?.["Google Doc ID"]);
}

export async function waitForQuoteDocId(
  pageId: string,
  fetchImpl: typeof fetch,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<string> {
  let docId = await readQuoteDocId(pageId, fetchImpl);
  for (const delay of quoteDocPollDelaysMs) {
    if (docId) return docId;
    await sleep(delay);
    docId = await readQuoteDocId(pageId, fetchImpl);
  }
  return docId;
}

async function googleFailure(response: Response, label: string): Promise<string> {
  const body = await response.text();
  console.error(label, response.status, redactGoogleBody(body));
  return quoteWordingError(response.status, body);
}

export async function quoteDocHasPlaceholders(docId: string, fetchImpl: typeof fetch): Promise<boolean> {
  const token = await googleToken(fetchImpl);
  const response = await fetchImpl(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(await googleFailure(response, "quote docs get"));
  console.error("quote docs get", response.status);
  return docTextHasQuotePlaceholders(googleDocPlainText(await response.json()));
}

async function quoteDocJson(docId: string, token: string, fetchImpl: typeof fetch): Promise<unknown> {
  const response = await fetchImpl(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(await googleFailure(response, "quote docs get"));
  console.error("quote docs get", response.status);
  return response.json();
}

async function quoteDocBatch(docId: string, token: string, requests: readonly unknown[], fetchImpl: typeof fetch, label: string): Promise<void> {
  if (requests.length === 0) return;
  const response = await fetchImpl(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ requests }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(await googleFailure(response, label));
  console.error(label, response.status);
}

export async function fillQuotePlaceholders(
  docId: string,
  sections: QuoteSections,
  fetchImpl: typeof fetch,
  options: { previousIssueDate?: string; today?: string; validUntil?: string; addressee?: string; quoteId?: string; address?: string; amountEx?: string } = {},
): Promise<void> {
  const token = await googleToken(fetchImpl);
  const current = await quoteDocJson(docId, token, fetchImpl);
  const today = options.today || melbourneDate(new Date());
  const docText = googleDocPlainText(current);
  await quoteDocBatch(docId, token, [
    ...quoteReplaceRequests(quotePlaceholderValues(sections)),
    ...quoteCopyFixRequests({
      docText,
      previousIssueDate: options.previousIssueDate ?? "",
      today,
      addressee: options.addressee ?? "",
    }),
    ...quoteHeaderRequests({
      docText,
      quoteId: options.quoteId ?? "",
      issueDate: today,
      validUntil: options.validUntil || quoteValidUntil(today),
      address: options.address ?? "",
    }),
    ...quoteAmountRequests(docText, options.amountEx ?? ""),
    ...quoteLeftoverPlaceholderRequests(docText),
  ], fetchImpl, "quote docs batchUpdate");
}

async function googleToken(fetchImpl: typeof fetch): Promise<string> {
  const body = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID?.trim() ?? "",
    client_secret: process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "",
    refresh_token: process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim() ?? "",
    grant_type: "refresh_token",
  });
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(await googleFailure(response, "quote google token refresh"));
  console.error("quote google token refresh", response.status);
  const json = (await response.json()) as { access_token?: string };
  if (!json.access_token) {
    console.error("quote google token refresh", response.status, "missing access_token");
    throw new Error("The quote wording could not be written. Google returned no access token.");
  }
  return json.access_token;
}
