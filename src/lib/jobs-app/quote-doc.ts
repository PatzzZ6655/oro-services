import type { Business } from "@/lib/jobs-app/types";
import { quotePlaceholderKeys, quoteReplaceRequests, type QuoteSections, type QuoteTextRequest } from "@/lib/jobs-app/draft-copy";
import { moneyCents, quoteMoneyFields, quotePriceLine, sameMoney } from "@/lib/platform/billing/money";

const notionVersion = "2025-09-03";
const quoteSources: Record<Business, string> = {
  emoro: "6fec0891-4ac2-4d53-a13b-4f3e67d52eee",
  emporo: "ee091037-f9ca-8218-b523-87b16fdf4085",
};

/** Notion's Due Date formula is Issue Date plus 14 days. The quote doc calls that valid until. */
export const quoteValidDays = 14;

/** Reads after the first one. The waits add up to about 60 seconds. */
export const quoteDocPollDelaysMs = [1_000, 2_000, 4_000, 7_000, 11_000, 15_000, 20_000];

export function quoteHookEnv(business: Business, pricing: "one" | "two"): string {
  if (business === "emoro") return pricing === "one" ? "MAKE_QUOTE_EMORO_ONE_URL" : "MAKE_QUOTE_EMORO_TWO_URL";
  return pricing === "one" ? "MAKE_QUOTE_EMPORO_ONE_URL" : "MAKE_QUOTE_EMPORO_TWO_URL";
}

export function quoteHookUrl(business: Business, pricing: "one" | "two"): string | null {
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

export function jobAddressKey(business: Business): string {
  return business === "emoro" ? "Property Address (rollup)" : "Address Rollup";
}

export function melbourneDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function addCalendarDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.slice(0, 10).split("-").map(Number);
  const date = new Date(Date.UTC(year, (month || 1) - 1, day || 1));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function quoteValidUntil(issueDate: string): string {
  return addCalendarDays(issueDate, quoteValidDays);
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

export function nextQuoteId(ids: readonly string[], business: Business): string {
  const prefix = quoteIdPrefix(business);
  const pattern = new RegExp(`^${prefix}(\\d+)$`);
  let max = 0;
  for (const id of ids) {
    const match = pattern.exec(id.trim());
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isFinite(value)) max = Math.max(max, value);
  }
  return `${prefix}${String(max + 1).padStart(4, "0")}`;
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

type MoneyRun = { content: string; start: number };
type MoneyBlock = { text: string; runs: MoneyRun[] };

function moneyBlocks(doc: unknown): MoneyBlock[] {
  const blocks: MoneyBlock[] = [];
  const add = (elements: unknown): void => {
    if (!Array.isArray(elements)) return;
    const runs: MoneyRun[] = [];
    for (const element of elements) {
      if (!element || typeof element !== "object") continue;
      const row = element as { startIndex?: unknown; textRun?: { content?: unknown } };
      if (typeof row.startIndex === "number" && typeof row.textRun?.content === "string") runs.push({ content: row.textRun.content, start: row.startIndex });
    }
    if (runs.length > 0) blocks.push({ text: runs.map((run) => run.content).join(""), runs });
  };
  const walk = (elements: unknown): void => {
    if (!Array.isArray(elements)) return;
    for (const element of elements) {
      if (!element || typeof element !== "object") continue;
      const row = element as { paragraph?: { elements?: unknown }; table?: { tableRows?: { tableCells?: { content?: unknown }[] }[] } };
      if (row.paragraph) add(row.paragraph.elements);
      for (const tableRow of row.table?.tableRows ?? []) {
        for (const cell of tableRow.tableCells ?? []) walk(cell.content);
      }
    }
  };
  const body = doc && typeof doc === "object" ? (doc as { body?: { content?: unknown } }).body : undefined;
  walk(body?.content);
  return blocks;
}

function moneySpan(block: MoneyBlock, expected: string): { start: number; end: number; text: string } | null {
  const pattern = /\$\s*[\d,]+(?:\.\d+)?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(block.text))) {
    if (!sameMoney(match[0], expected)) continue;
    const from = match.index;
    const to = match.index + match[0].length;
    let seen = 0;
    let start = -1;
    let end = -1;
    for (const run of block.runs) {
      const runEnd = seen + run.content.length;
      if (start < 0 && from < runEnd) start = run.start + (from - seen);
      if (to <= runEnd) {
        end = run.start + (to - seen);
        break;
      }
      seen = runEnd;
    }
    if (start >= 0 && end > start) return { start, end, text: match[0] };
  }
  return null;
}

function paintMoney(sample: string, amount: string): string {
  const cents = moneyCents(amount);
  if (cents === null) return sample;
  const prefix = sample.match(/^\$\s*/)?.[0] ?? "$";
  const whole = Math.floor(cents / 100);
  const frac = cents % 100;
  const showCents = frac !== 0 || /\.\d/.test(sample);
  const number = showCents ? `${whole.toLocaleString("en-AU")}.${String(frac).padStart(2, "0")}` : whole.toLocaleString("en-AU");
  return `${prefix}${number}`;
}

function shownBlock(text: string): string {
  return text.replace(/\n+$/g, "").trim();
}

function nearbyMoney(blocks: MoneyBlock[], index: number, expected: string, stop: RegExp): { start: number; end: number; text: string } | null {
  for (let step = 0; step <= 3 && index + step < blocks.length; step += 1) {
    const block = blocks[index + step]!;
    const shown = shownBlock(block.text);
    if (step > 0 && stop.test(shown)) return null;
    const span = moneySpan(block, expected);
    if (span) return span;
    if (/\$\s*[\d,]+/.test(shown)) return null;
  }
  return null;
}

/** Deposit and final payment amounts only. A 50% column between the label and the amount is skipped. Other cells stay. */
export function quoteDepositFinalRequests(doc: unknown, input: { depositFrom: string; finalFrom: string; depositTo: string; finalTo: string }): QuoteRepairRequest[] {
  const blocks = moneyBlocks(doc);
  const edits: { start: number; end: number; text: string; to: string }[] = [];
  const take = (label: RegExp, from: string, to: string, stop: RegExp) => {
    if (!from || !to || sameMoney(from, to)) return;
    for (let index = 0; index < blocks.length; index += 1) {
      const shown = shownBlock(blocks[index]!.text);
      if (shown.length === 0 || shown.length > 120 || !label.test(shown) || /estimated total/i.test(shown)) continue;
      const span = nearbyMoney(blocks, index, from, stop);
      if (!span || edits.some((edit) => edit.start === span.start)) continue;
      edits.push({ ...span, to });
      return;
    }
  };
  take(/\bdeposit\b/i, input.depositFrom, input.depositTo, /final payment|estimated total|^total:/i);
  take(/final payment/i, input.finalFrom, input.finalTo, /\bdeposit\b|estimated total|^total:/i);
  return edits.sort((left, right) => right.start - left.start).flatMap((edit) => [
    { deleteContentRange: { range: { startIndex: edit.start, endIndex: edit.end } } },
    { insertText: { location: { index: edit.start }, text: paintMoney(edit.text, edit.to) } },
  ]);
}

/** Writes one Docs batch. An empty list does nothing. */
export async function applyQuoteDocRequests(docId: string, token: string, requests: readonly unknown[], fetchImpl: typeof fetch): Promise<void> {
  if (requests.length === 0) return;
  const response = await fetchImpl(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ requests }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The deposit and final payment were not written.");
}

const amountWindowStop = /estimated total|^total:|service overview|scope of works|inclusions|pricing/i;

function amountAfterLabel(lines: readonly string[], index: number, ownLabel: RegExp): { amount: string; half: boolean } {
  const window: string[] = [];
  for (let cursor = index; cursor < Math.min(lines.length, index + 4); cursor += 1) {
    const line = lines[cursor] ?? "";
    if (cursor > index && (amountWindowStop.test(line) || (/final payment|\bdeposit\b/i.test(line) && !ownLabel.test(line)))) break;
    window.push(line);
  }
  const half = window.some((line) => /50\s*%/.test(line));
  for (const line of window) {
    const found = line.match(/\$\s*([\d,]+(?:\.\d+)?)/);
    if (found?.[1]) return { amount: found[1].replace(/,/g, ""), half };
  }
  return { amount: "", half };
}

/** Amounts and scope read back from a generated quote. Missing figures stay blank. */
export function quoteFiguresFromText(text: string): { scope: string; amountEx: string; amountInc: string; depositInc: string; finalInc: string; quoteId: string; depositLabeledHalf: boolean; finalLabeledHalf: boolean } {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const figure = (label: RegExp, from = 0) => {
    const index = lines.findIndex((line, lineIndex) => lineIndex >= from && label.test(line));
    if (index < 0) return "";
    const onLine = lines[index]?.match(/\$\s*([\d,]+(?:\.\d+)?)/);
    if (onLine?.[1]) return onLine[1].replace(/,/g, "");
    const next = lines[index + 1]?.match(/\$\s*([\d,]+(?:\.\d+)?)/);
    return next?.[1] ? next[1].replace(/,/g, "") : "";
  };
  const labeled = (label: RegExp) => {
    for (let index = 0; index < lines.length; index += 1) {
      if (!label.test(lines[index] ?? "")) continue;
      const found = amountAfterLabel(lines, index, label);
      if (found.amount) return found;
    }
    return { amount: "", half: false };
  };
  const deposit = labeled(/\bdeposit\b/i);
  const finalPayment = labeled(/final payment/i);
  const overview = lines.findIndex((line) => /service overview/i.test(line));
  const stop = lines.findIndex((line, index) => index > overview && /scope of works|inclusions|pricing|estimated total/i.test(line));
  const scope = overview >= 0 ? lines.slice(overview + 1, stop > overview ? stop : overview + 2).join(" ") : "";
  const quoteLine = lines.find((line) => /TEST_Q_S\d+|EMB_Q_\d+|EMP_Q_\d+/.test(line)) ?? "";
  const quoteId = quoteLine.match(/TEST_Q_S\d+|EMB_Q_\d+|EMP_Q_\d+/)?.[0] ?? "";
  return {
    scope,
    amountEx: figure(/estimated total \(excl/i),
    amountInc: figure(/estimated total \(incl/i),
    depositInc: deposit.amount,
    finalInc: finalPayment.amount,
    depositLabeledHalf: deposit.half,
    finalLabeledHalf: finalPayment.half,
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

export type StoredQuote = { pageId: string; quoteId: string; docId: string; issueDate: string; status: string };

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

export async function findJobQuotes(business: Business, jobPageId: string, fetchImpl: typeof fetch): Promise<StoredQuote[]> {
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
      if (!row.id) continue;
      const properties = row.properties ?? {};
      found.push({
        pageId: row.id,
        quoteId: plain(properties["Quote ID"]),
        docId: plain(properties["Google Doc ID"]),
        issueDate: dateStart(properties["Issue Date"]),
        status: selectName(properties.Status),
      });
    }
    if (!listed.hasMore) break;
    cursor = listed.cursor;
  }
  return found;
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

export async function readQuoteDocId(pageId: string, fetchImpl: typeof fetch): Promise<string> {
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
