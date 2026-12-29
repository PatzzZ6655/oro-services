import { stripAmounts } from "@/lib/jobs-app/draft-copy";
import { invoiceTypeLabel, type InvoiceTask, type InvoiceType } from "@/lib/jobs-app/invoice";
import { invoiceDueDate as dueThirtyDays, numberTokenValue } from "@/lib/platform/invoices/tokens";
import type { BillingBusiness } from "@/lib/platform/billing/types";

/** Copies only. These template files are never edited. */
export const invoiceTemplates = {
  emoro: {
    general: "1LqJU2VfEnTKiqV46s577DKRezEKwuXxB1kvMrTRURiI",
    deposit: "1edNrMt3jONP0bP1BlZFfjnVSd_Wug6tuULLLw20-N-U",
    stage1: "1F9Sptc3dFBDDhVOwy6-HzLVnXXx7cFiI1sl4F101TDU",
    stage2: "1aG7FFShkONxCqHjn5p_96w-qO6W-JzkAJKYt1Ha7w-8",
    final: "1H1y1axDGKBd7YI14ys8vRiDhuuh67GuF6xORPrEtJX4",
  },
  emporo: {
    general: "19FrhDZqbyQVWGYfpfYwCQG7d9S41chupgIce3BXwU0U",
    deposit: "1KMuRBBFq1hMaJOsIXljVymfZALabFfXYDRq39gIXwmI",
    stage1: "1POgTFzoVl2yBpww23iAYZUl5ze0T90VOXnS9SZ6-tV4",
    stage2: "1h0PLjjgpS9cHBHkdZDOyLqv-C1I6HGsSDOm_iUrQgiA",
    final: "1jZt4U4RCFtwjvpJS08UWIgaEJ78xSobLdvDk0MAtIrw",
  },
} as const;

export const generalInvoiceTemplate = {
  emoro: invoiceTemplates.emoro.general,
  emporo: invoiceTemplates.emporo.general,
} as const;

export function invoiceTemplateId(business: BillingBusiness, type: string): string {
  const row = invoiceTemplates[business] as Record<string, string>;
  return row[type] ?? "";
}

/** A file counts only when its name is that type. Another Doc in the folder is not used. */
export function templateNameMatches(type: string, name: string): boolean {
  const text = name.toLowerCase();
  if (type === "deposit") return text.includes("deposit");
  if (type === "stage1") return text.includes("stage 1");
  if (type === "stage2") return text.includes("stage 2");
  if (type === "final") return text.includes("final");
  if (type === "general") return text.includes("general");
  return false;
}

export function invoiceTypeChoice(type: string, file: { id: string; name: string } | null): { type: string; available: boolean; note: string } {
  const label = type === "general" || type === "deposit" || type === "final" || type === "stage1" || type === "stage2" ? invoiceTypeLabel(type as InvoiceType) : "Invoice";
  if (!file?.id || !templateNameMatches(type, file.name)) {
    return { type, available: false, note: `The ${label} template was not found. This type is off.` };
  }
  return { type, available: true, note: "" };
}

export function optionalModulesFor(type: string): (keyof InvoiceModules)[] {
  if (type === "general" || type === "final") return ["materials", "callout", "variation", "deduction", "qa", "notesTerms", "investigative", "customNote"];
  return [];
}

export function invoiceKeptNote(type: string): string {
  if (type === "deposit") return "The Scheduling Hold Note and the condition bullets stay in the copy. Amounts stay blank.";
  if (type === "stage1" || type === "stage2") return "The 30/30/30/10 schedule is filled from the quote total. The 7-day terms stay.";
  if (type === "final") return "The deposit already paid and the balance rows stay in the copy. Amounts stay blank.";
  return "Unticked parts are removed from the copy. The template is left as it is. Amounts stay blank.";
}

/** Earlier deposit and stage invoices, for the Final screen. Amounts are not copied into the Doc. */
export function priorStageHint(rows: readonly { number: string; type: string }[]): string[] {
  return rows.flatMap((row) => {
    if (row.type !== "deposit" && row.type !== "stage1" && row.type !== "stage2") return [];
    const number = row.number.trim();
    return [`${invoiceTypeLabel(row.type)} ${number}`.trim()];
  });
}

/** Make's Draft folders. The copy is created here. The folders are not moved. */
export const draftInvoiceFolder = {
  emoro: "1kgX60OtCHr5butGGckJdRgCEREnUKvax",
  emporo: "1UiiKRytfOz31cMduyT-4IG5sNjBrxsTd",
} as const;

const moneyToken = /subtotal_ex_gst|gst_amount|total_inc_gst|labour_amount|materials_amount|callout_fee|variation_amount|callout_deduction|variation_desc/;

/** Printed on the current Stage 1 and Stage 2 templates. Deposit, rough-in, fit-off, final. */
const stagePercents = [30, 30, 30, 10] as const;

const stageScheduleTokens = [
  "stage1_ex_gst", "stage1_gst", "stage1_inc_gst", "stage1_status",
  "stage2_ex_gst", "stage2_gst", "stage2_inc_gst", "stage2_status",
  "stage3_ex_gst", "stage3_gst", "stage3_inc_gst", "stage3_status",
  "stage4_ex_gst", "stage4_gst", "stage4_inc_gst", "stage4_status",
  "amount_due_now_inc_gst",
] as const;

export type StageMoney = { ex: string; gst: string; inc: string };

export type StageSchedule = {
  rows: { ex: string; gst: string; inc: string; status: string }[];
  project: StageMoney;
  dueNowInc: string;
};

function amountCents(value: string): number | null {
  const cleaned = quotedExGst(value);
  if (!cleaned || !/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole, frac = ""] = cleaned.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0").slice(0, 2));
}

function moneyLabel(cents: number): string {
  const whole = Math.floor(Math.abs(cents) / 100);
  const frac = String(Math.abs(cents) % 100).padStart(2, "0");
  return `${whole.toLocaleString("en-AU")}.${frac}`;
}

function sliceMoney(exCents: number): StageMoney {
  const gst = Math.round(exCents / 10);
  return { ex: moneyLabel(exCents), gst: moneyLabel(gst), inc: moneyLabel(exCents + gst) };
}

/**
 * 30/30/30/10 of the ex-GST project total. GST is 10% of each slice.
 * The last slice takes the leftover cents so the four ex-GST amounts add up.
 * A Stage 1 invoice is the rough-in row. A Stage 2 invoice is the fit-off row.
 */
export function stageScheduleFromEx(projectEx: string, kind: "stage1" | "stage2", paid: { deposit: boolean; stage1: boolean }): StageSchedule | null {
  const cents = amountCents(projectEx);
  if (cents === null || cents <= 0) return null;
  const ex: number[] = [];
  let used = 0;
  for (let index = 0; index < 3; index += 1) {
    const part = Math.round((cents * stagePercents[index]) / 100);
    ex.push(part);
    used += part;
  }
  ex.push(cents - used);
  const current = kind === "stage1" ? 1 : 2;
  const earlierPaid = [paid.deposit, paid.stage1, false, false];
  const rows = ex.map((part, index) => ({
    ...sliceMoney(part),
    status: index === current ? "Due Now" : index < current && earlierPaid[index] ? "Paid" : "Pending",
  }));
  const gst = Math.round(cents / 10);
  return {
    rows,
    project: { ex: moneyLabel(cents), gst: moneyLabel(gst), inc: moneyLabel(cents + gst) },
    dueNowInc: rows[current]?.inc ?? "",
  };
}

/** The deposit Doc's project total. A leftover token name is not an amount. */
export function depositProjectExFromText(text: string): string {
  const match = /Project Total \(Excl\. GST\):?\s*\$?\s*([\d,]+(?:\.\d{1,2})?)/i.exec(text);
  return match ? quotedExGst(match[1] ?? "") : "";
}

/** The sample sentences under Recommendation in both General templates. */
export const workPlaceholderSentences = [
  "The existing [item] is [worn / deteriorated / damaged] and will eventually require [repair / replacement].",
  "Alternatively, depending on its overall condition, [lower-cost option, e.g. coating / resealing / relining] may help prolong its remaining life.",
  "The [tenant / owner] is to monitor the area [during the next heavy downpour / in normal use] and advise if [any further water entry / the issue] occurs.",
  "[CCTV inspection / further investigation] is recommended to confirm [the condition / the source].",
] as const;

export type TextReplace = { replaceAllText: { containsText: { text: string; matchCase: boolean }; replaceText: string } };

export type InvoiceModules = {
  recommendation: boolean;
  materials: boolean;
  callout: boolean;
  variation: boolean;
  deduction: boolean;
  qa: boolean;
  notesTerms: boolean;
  investigative: boolean;
  customNote: boolean;
};

export const invoiceModulesOff: InvoiceModules = {
  recommendation: false,
  materials: false,
  callout: false,
  variation: false,
  deduction: false,
  qa: false,
  notesTerms: false,
  investigative: false,
  customNote: false,
};

export type InvoiceDocEdit =
  | { deleteContentRange: { range: { startIndex: number; endIndex: number } } }
  | { deleteTableRow: { tableCellLocation: { tableStartLocation: { index: number }; rowIndex: number; columnIndex: number } } };

function clip(value: string, max = 2000): string {
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

/** Drops dollar amounts. A visit count such as "2 visits" stays. */
export function withoutMoney(value: string): string {
  return stripAmounts(value)
    .replace(/\b\d[\d,]*(?:\.\d+)?\s*(?:ex|incl|plus)?\s*gst\b/gi, "")
    .replace(/\bgst\s*(?:of\s*)?\d[\d,]*(?:\.\d+)?\b/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+\n/g, "\n")
    .trim();
}

/** The ex-GST figure from an accepted quote. It is a suggestion, not a Doc value. */
export function quotedExGst(amount: string): string {
  const match = amount.replace(/,/g, "").match(/(\d+(?:\.\d{1,2})?)/);
  return match?.[1] ?? "";
}

/**
 * Uses the number the wizard showed. A different reuse or gap number does not replace it.
 * An unsent draft number is kept when that is the number that was shown.
 */
export function nextInvoiceNumber(requested: string, taken: readonly string[], allocated = "", reuse = ""): string {
  const used = new Set(taken.map((number) => number.trim()).filter(Boolean));
  const asked = requested.trim();
  const kept = reuse.trim();
  if (/^TEST_INV_S\d+$/.test(asked) && (!used.has(asked) || asked === kept)) return asked;
  if (/^TEST_INV_S\d+$/.test(kept)) return kept;
  const fresh = allocated.trim();
  if (/^TEST_INV_S\d+$/.test(fresh) && !used.has(fresh)) return fresh;
  return "";
}

export function amountSuggestion(amountEx: string): string {
  const amount = quotedExGst(amountEx);
  return amount ? `${amount} ex GST` : "";
}

export function melbourneIssueDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Deposit, General, and Final use 30 days. */
export function generalDueDate(issueDate: string): string {
  return dueThirtyDays(issueDate, "current") ?? "";
}

export function addCalendarDays(issueDate: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(issueDate.trim());
  if (!match) return "";
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  date.setUTCDate(date.getUTCDate() + days);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** Stage 1 and Stage 2 are due in 7 days. Deposit, General, and Final are due in 30 days. */
export function invoiceRecordDueDate(type: string, issueDate: string): string {
  if (type === "stage1" || type === "stage2") return addCalendarDays(issueDate, 7);
  return generalDueDate(issueDate);
}

export function generalInvoiceFileName(input: { number: string; address: string; issueDate: string; business: BillingBusiness }): string {
  const address = input.address.replace(/[\\/]/g, " ").replace(/\s+/g, " ").trim();
  const brand = input.business === "emoro" ? "Emoro Building" : "Emporo Plumbing";
  return `${input.number}_${address}_${input.issueDate}_${brand}`.slice(0, 240);
}

export function invoiceCarryBrief(input: {
  address: string;
  customer: string;
  tenants: readonly string[];
  description: string;
  dictation: string;
  leaveNotes: string;
  leaveIssues: string;
  outcome: string;
  photoNotes: string;
  quoteScope: string;
  quoteLines: readonly { label: string }[];
  amountEx: string;
}): { brief: string; amountEx: string } {
  const lines = input.quoteLines
    .map((line) => withoutMoney(line.label))
    .filter(Boolean);
  const amountEx = quotedExGst(input.amountEx);
  const parts = [
    input.address.trim() ? `Address: ${input.address.trim()}` : "",
    input.customer.trim() ? `Invoice to: ${input.customer.trim()}` : "",
    input.tenants.length > 0 ? `Tenants: ${input.tenants.map((name) => name.trim()).filter(Boolean).join(", ")}` : "",
    input.description.trim() ? `Job: ${withoutMoney(input.description)}` : "",
    input.outcome === "complete" ? "The job was marked complete on Leave." : "",
    input.leaveNotes.trim() ? `Leave notes: ${withoutMoney(input.leaveNotes)}` : "",
    input.leaveIssues.trim() ? `Leave issues: ${withoutMoney(input.leaveIssues)}` : "",
    input.photoNotes.trim() ? `Photo notes: ${withoutMoney(input.photoNotes)}` : "",
    input.quoteScope.trim() ? `Accepted quote: ${withoutMoney(input.quoteScope)}` : "",
    lines.length > 0 ? `Quoted work: ${lines.join("; ")}` : "",
    input.dictation.trim() ? `Pat's note: ${withoutMoney(input.dictation)}` : "",
  ].filter(Boolean);
  return { brief: parts.join("\n"), amountEx: amountEx ?? "" };
}

function replace(text: string, replaceText: string): TextReplace {
  return { replaceAllText: { containsText: { text, matchCase: true }, replaceText } };
}

/** Non-money tokens plus the Work Completed wording. Money tokens are not in the list. */
export function invoiceFillRequests(input: {
  customerName: string;
  address: string;
  invoiceNumber: string;
  issueDate: string;
  dueDate: string;
  primaryObjective: string;
  tasks: readonly InvoiceTask[];
  recommendation: string;
  notesMode: string;
  notesText: string;
  keepRecommendation?: boolean;
  keepCustomNote?: boolean;
  kind?: string;
  business?: BillingBusiness;
  scopeArea?: string;
  stage?: StageSchedule | null;
}): TextReplace[] {
  const kind = input.kind || "general";
  const business = input.business ?? "emoro";
  const objective = clip(withoutMoney(input.primaryObjective));
  const taskLines = input.tasks
    .map((task) => [clip(withoutMoney(task.label), 120), clip(withoutMoney(task.text))].filter(Boolean).join(": "))
    .filter(Boolean);
  const custom = input.keepCustomNote ? clip(withoutMoney(input.notesText)) : input.keepCustomNote === undefined && input.notesMode !== "remove" ? clip(withoutMoney(input.notesText)) : "";
  const tasks = [...taskLines, custom].filter(Boolean).join("\n");
  const recommendation = input.keepRecommendation === false ? "" : clip(withoutMoney(input.recommendation));
  const scope = clip(withoutMoney(input.scopeArea ?? ""));
  const requests: TextReplace[] = [];
  const token = (name: string, value: string) => {
    const next = clip(value, 300);
    if (next) requests.push(replace(name, next));
  };
  const staged = kind === "stage1" || kind === "stage2";
  const written = kind === "general" || kind === "final";
  if (kind === "deposit") token("client_name", input.customerName);
  else token("customer_name", input.customerName);
  token("property_address", input.address);
  if (kind === "deposit") token("invoice_no", numberTokenValue(business, "deposit", input.invoiceNumber));
  else token("invoice_number", numberTokenValue(business, kind === "final" || staged ? kind : "general", input.invoiceNumber));
  token("invoice_date", input.issueDate);
  if (kind === "deposit" && business === "emoro") token("deposit_due_date", input.dueDate);
  if (!staged && kind !== "deposit") token("due_date", input.dueDate);
  if (objective && kind === "general") requests.push(replace("Primary Objective", `Primary Objective\n${objective}`));
  if (tasks && kind === "general") requests.push(replace("Tasks Completed", `Tasks Completed\n${tasks}`));
  if ((staged || kind === "final") && objective) requests.push(replace("{{job_description}}", objective));
  if (kind === "final" && tasks) requests.push(replace("{{tasks_completed}}", tasks));
  if (kind === "deposit" && scope) requests.push(replace("{{scope_area}}", scope));
  if (staged && input.stage) {
    input.stage.rows.forEach((row, index) => {
      const name = index + 1;
      requests.push(replace(`{{stage${name}_ex_gst}}`, row.ex));
      requests.push(replace(`{{stage${name}_gst}}`, row.gst));
      requests.push(replace(`{{stage${name}_inc_gst}}`, row.inc));
      requests.push(replace(`{{stage${name}_status}}`, row.status));
    });
    requests.push(replace("{{amount_due_now_inc_gst}}", input.stage.dueNowInc));
    requests.push(replace("project_total_ex_gst", input.stage.project.ex));
    requests.push(replace("project_gst", input.stage.project.gst));
    requests.push(replace("project_total_inc_gst", input.stage.project.inc));
  } else if (staged) {
    for (const name of stageScheduleTokens) requests.push(replace(`{{${name}}}`, ""));
  }
  if (written && input.keepRecommendation !== false && recommendation) {
    workPlaceholderSentences.forEach((sentence, index) => {
      requests.push(replace(sentence, index === 0 ? recommendation : ""));
    });
  }
  return requests;
}

export function fillWritesMoney(requests: readonly TextReplace[]): boolean {
  return requests.some((request) => moneyToken.test(request.replaceAllText.containsText.text) || /\$\s?\d/.test(request.replaceAllText.replaceText));
}

type DocParagraph = { text: string; start: number; end: number };
type DocCell = { paragraphs: DocParagraph[]; text: string };
type DocRow = { cells: DocCell[] };
type DocTable = { start: number; end: number; rows: DocRow[]; text: string };

function paragraphText(paragraph: { elements?: { textRun?: { content?: unknown } }[] }): string {
  return (paragraph.elements ?? []).map((element) => (typeof element.textRun?.content === "string" ? element.textRun.content : "")).join("");
}

function cellOf(cell: { content?: unknown[] }): DocCell {
  const content = Array.isArray(cell.content) ? cell.content : [];
  const paragraphs = content.flatMap((element) => {
    if (!element || typeof element !== "object") return [];
    const row = element as { startIndex?: unknown; endIndex?: unknown; paragraph?: { elements?: { textRun?: { content?: unknown } }[] } };
    if (!row.paragraph || typeof row.startIndex !== "number" || typeof row.endIndex !== "number" || row.endIndex <= row.startIndex) return [];
    return [{ text: paragraphText(row.paragraph), start: row.startIndex, end: row.endIndex }];
  });
  return { paragraphs, text: paragraphs.map((item) => item.text).join("") };
}

function tablesOf(doc: unknown): DocTable[] {
  const body = doc && typeof doc === "object" ? (doc as { body?: { content?: unknown[] } }).body : undefined;
  if (!Array.isArray(body?.content)) return [];
  return body.content.flatMap((element) => {
    if (!element || typeof element !== "object") return [];
    const table = element as { startIndex?: unknown; endIndex?: unknown; table?: { tableRows?: { tableCells?: { content?: unknown[] }[] }[] } };
    if (!table.table?.tableRows || typeof table.startIndex !== "number" || typeof table.endIndex !== "number") return [];
    const rows = table.table.tableRows.map((row) => ({ cells: (row.tableCells ?? []).map((cell) => cellOf(cell)) }));
    return [{ start: table.startIndex, end: table.endIndex, rows, text: rows.map((row) => row.cells.map((cell) => cell.text).join(" ")).join("\n") }];
  });
}

function shown(text: string): string {
  return text.replace(/\n+$/g, "").trim();
}

function paragraphDelete(paragraph: DocParagraph, cellEnd: number): InvoiceDocEdit | null {
  const end = paragraph.end === cellEnd && paragraph.end - paragraph.start > 1 ? paragraph.end - 1 : paragraph.end;
  if (end <= paragraph.start) return null;
  return { deleteContentRange: { range: { startIndex: paragraph.start, endIndex: end } } };
}

const keptAmountRow = /^(description|amount \(aud\)|labour|subtotal \(excl\. gst\):|gst \(10%\):|total \(incl\. gst\).*amount due:)$/i;

function amountRowKind(label: string): keyof Pick<InvoiceModules, "materials" | "callout" | "variation" | "deduction"> | "" {
  if (/^materials$/i.test(label)) return "materials";
  if (/^call-out fee$/i.test(label)) return "callout";
  if (/other\s*\/\s*variation/i.test(label)) return "variation";
  if (/call-out fee deduction/i.test(label)) return "deduction";
  return "";
}

/** Deletes unticked modules from a copied Doc. Header, invoice details, the work headings, the total rows, and payment terms stay. */
export function invoiceModuleDeletes(doc: unknown, modules: InvoiceModules, options: {preservePayment?:boolean} = {}): InvoiceDocEdit[] {
  const ranked: { at: number; request: InvoiceDocEdit }[] = [];
  for (const table of tablesOf(doc)) {
    if (options.preservePayment && /(?:PAYMENT TERMS|Account Name:|Bank Details|BSB:|Account Number:)/i.test(table.text)) continue;
    if (/QUALITY ASSURANCE/i.test(table.text) && !modules.qa && !/PAYMENT TERMS/i.test(table.text)) {
      ranked.push({ at: table.start, request: { deleteContentRange: { range: { startIndex: table.start, endIndex: table.end } } } });
      continue;
    }
    const notesTable = /INVESTIGATIVE REPAIRS|standard terms/i.test(table.text);
    if (notesTable && !/PAYMENT TERMS/i.test(table.text)) {
      if (!modules.notesTerms && !modules.investigative) {
        ranked.push({ at: table.start, request: { deleteContentRange: { range: { startIndex: table.start, endIndex: table.end } } } });
        continue;
      }
      for (const row of table.rows) {
        for (const cell of row.cells) {
          const cellEnd = cell.paragraphs.at(-1)?.end ?? 0;
          for (const paragraph of cell.paragraphs) {
            const text = shown(paragraph.text);
            const terms = /standard terms/i.test(text);
            const investigative = /INVESTIGATIVE REPAIRS|Some faults, such as leaks/i.test(text);
            if ((terms && !modules.notesTerms) || (investigative && !modules.investigative)) {
              const request = paragraphDelete(paragraph, cellEnd);
              if (request && "deleteContentRange" in request) ranked.push({ at: request.deleteContentRange.range.startIndex, request });
            }
          }
        }
      }
    }
    if (/Subtotal \(excl\. GST\)/i.test(table.text) && /Materials/i.test(table.text)) {
      table.rows.forEach((row, rowIndex) => {
        const label = shown(row.cells[0]?.text ?? "");
        if (keptAmountRow.test(label)) return;
        const kind = amountRowKind(label);
        if (!kind || modules[kind]) return;
        ranked.push({
          at: table.start + rowIndex / 1000,
          request: { deleteTableRow: { tableCellLocation: { tableStartLocation: { index: table.start }, rowIndex, columnIndex: 0 } } },
        });
      });
    }
    if (/Primary Objective/.test(table.text) && /Recommendation/.test(table.text) && !modules.recommendation) {
      for (const row of table.rows) {
        for (const cell of row.cells) {
          const cellEnd = cell.paragraphs.at(-1)?.end ?? 0;
          for (const paragraph of cell.paragraphs) {
            const text = shown(paragraph.text);
            const recommendation = text === "Recommendation" || workPlaceholderSentences.some((sentence) => text.includes(sentence.slice(0, 24)));
            if (!recommendation || text === "Primary Objective" || text.startsWith("Tasks Completed")) continue;
            const request = paragraphDelete(paragraph, cellEnd);
            if (request && "deleteContentRange" in request) ranked.push({ at: request.deleteContentRange.range.startIndex, request });
          }
        }
      }
    }
  }
  return ranked.sort((left, right) => right.at - left.at).map((item) => item.request);
}
