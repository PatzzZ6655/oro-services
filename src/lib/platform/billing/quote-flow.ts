import type { PhotoFact } from "@/lib/jobs-app/photo-facts";

export type QuoteLine = { label: string; amount: string };

export type EmailQuote = {
  scope: string;
  lines: QuoteLine[];
  amount: string;
  text: string;
};

const inspectionLine = /subject to (a )?site inspection/i;

/** Quoting and Quoting (Scheduled) both count. In Progress does not. */
export function quotingStatus(status: string): boolean {
  return /^Quoting\b/.test(status.trim());
}

export function beforePhotoNotes(facts: readonly PhotoFact[]): string {
  return facts
    .filter((fact) => fact.before)
    .map((fact) => cleanPhotoNote(fact))
    .filter(Boolean)
    .join("\n");
}

export function afterPhotoNotes(facts: readonly PhotoFact[]): string {
  return facts
    .filter((fact) => fact.after)
    .map((fact) => cleanPhotoNote(fact))
    .filter(Boolean)
    .join("\n");
}

function cleanPhotoNote(fact: PhotoFact): string {
  const raw = fact.note?.trim();
  if (raw) return `${fact.label}: ${raw}`;
  const note = fact.text
    .replace(/\s*Before photo (?:on file|not on file)\.\s*/g, " ")
    .replace(/\s*After photo (?:on file|not on file)\.\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return note ? `${fact.label}: ${note}` : "";
}

const internalNote = /do not contact|lumi ai|test job for/i;

/** Drops staff-only lines. A photo note's commas stay commas. */
export function customerFacingBrief(text: string): string {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !internalNote.test(line))
    .join("\n");
}

/** Title and address are checked on their own. A work title must not hide a TEST address. */
export function showsQuotePdfCheck(title: string, address: string): boolean {
  return /^TEST\b/i.test(title.trim()) || /^TEST\b/i.test(address.trim());
}

export function filledAmount(value: string): boolean {
  return /^\d+(\.\d{1,2})?$/.test(value.replace(/[$,]/g, "").trim());
}

export function amountsReady(pricing: "one" | "two", totals: { one: string; a: string; b: string }): boolean {
  if (pricing === "two") return filledAmount(totals.a) && filledAmount(totals.b);
  return filledAmount(totals.one);
}

/** Puts the price Pat typed into the first empty note, so the formal PDF is not blank. */
export function notesWithPrice(notes: readonly string[], priceLine: string): string[] {
  const line = priceLine.trim();
  const next = notes.length > 0 ? [...notes] : [""];
  if (!line) return next;
  const empty = next.findIndex((note) => !note.trim());
  if (empty >= 0) next[empty] = line;
  else next[next.length - 1] = `${next[next.length - 1]}\n${line}`.trim();
  return next;
}

/** Notes for a quote that may have no photos. Never adds a site-inspection caveat. */
export function blindQuoteBrief(input: { description?: string; note?: string; photoNotes?: string; pmText?: string }): string {
  return [input.description, input.note, input.photoNotes, input.pmText]
    .map((part) => withoutInspectionCaveat(part ?? ""))
    .filter(Boolean)
    .join("\n\n");
}

export function withoutInspectionCaveat(text: string): string {
  return text
    .split("\n")
    .filter((line) => !inspectionLine.test(line))
    .join("\n")
    .trim();
}

export function emailQuoteText(input: { scope: string; lines: readonly QuoteLine[]; amount: string }): string {
  const lines = input.lines
    .filter((line) => line.label.trim())
    .map((line) => (line.amount.trim() ? `${line.label.trim()} — ${line.amount.trim()}` : line.label.trim()));
  return withoutInspectionCaveat([input.scope.trim(), ...lines, input.amount.trim() ? `Total ${input.amount.trim()}` : ""].filter(Boolean).join("\n"));
}

function money(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return value.toFixed(2);
  const text = typeof value === "string" ? value.replace(/[$,]/g, "").trim() : "";
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return "";
  const [whole, frac = ""] = text.split(".");
  return `${whole}.${frac.padEnd(2, "0").slice(0, 2)}`;
}

export function parseEmailQuoteJson(raw: string): EmailQuote | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const row = parsed as { scope?: unknown; lines?: unknown; amount?: unknown };
  const lines = Array.isArray(row.lines)
    ? row.lines.slice(0, 12).flatMap((item) => {
        const line = item && typeof item === "object" ? (item as { label?: unknown; amount?: unknown }) : {};
        const label = withoutInspectionCaveat(typeof line.label === "string" ? line.label : "");
        if (!label) return [];
        return [{ label, amount: money(line.amount) }];
      })
    : [];
  const scope = withoutInspectionCaveat(typeof row.scope === "string" ? row.scope : "");
  const amount = money(row.amount);
  if (!scope && lines.length === 0) return null;
  return { scope, lines, amount, text: emailQuoteText({ scope, lines, amount }) };
}

export type StoredEmail = { id: string; subject: string; body: string };

/** A stored or already-fetched message. The job description is included only when it looks like an email. */
export function storedEmails(input: { description?: string; sent?: readonly StoredEmail[] }): StoredEmail[] {
  const sent = (input.sent ?? []).filter((item) => item.id && item.body.trim());
  const description = (input.description ?? "").trim();
  const looksLikeEmail = /^from:|^subject:/im.test(description);
  if (!looksLikeEmail) return [...sent];
  return [{ id: "job-description", subject: "Stored email", body: description }, ...sent];
}

export function linesFromEmail(text: string): QuoteLine[] {
  return text.split("\n").flatMap((line) => {
    const match = /^\s*[-*]?\s*(.+?)\s+\$?\s*(\d+(?:\.\d{1,2})?)\s*$/.exec(line);
    if (!match) return [];
    const label = withoutInspectionCaveat(match[1] ?? "");
    if (!label || inspectionLine.test(label)) return [];
    return [{ label, amount: money(match[2]) }];
  });
}

export function shouldConfirmAcceptance(input: { nextStatus: string; quoteCount: number; accepted: boolean }): boolean {
  return /^In Progress\b/.test(input.nextStatus.trim()) && input.quoteCount > 0 && !input.accepted;
}

export function winRate(input: { quotes: number; accepted: number }): { quotes: number; accepted: number; rate: string } {
  if (input.quotes <= 0) return { quotes: 0, accepted: 0, rate: "—" };
  const accepted = Math.min(input.accepted, input.quotes);
  return { quotes: input.quotes, accepted, rate: `${Math.round((accepted / input.quotes) * 100)}%` };
}

/** A tax-invoice draft from an accepted quote. The Word template is not changed. */
export function invoicePrefillFromQuote(quote: EmailQuote, additions: string): { primaryObjective: string; tasks: { label: string; text: string }[]; recommendation: string; notesText: string } {
  const scope = quote.scope.replace(/\s+/g, " ").trim();
  const amount = quote.amount.replace(/\s+/g, " ").trim();
  const extra = additions.replace(/\s+/g, " ").trim();
  const tasks = [{ label: "Price as quoted", text: [scope, amount ? `${amount} ex GST.` : ""].filter(Boolean).join(" ") }];
  if (extra) tasks.push({ label: "Additional work", text: extra });
  return { primaryObjective: scope, tasks, recommendation: "", notesText: "" };
}

/** Price as quoted stays. Only ticked photo notes are added, as one Additional work task. */
export function invoiceDraftTasks(input: {
  tasks: readonly { label: string; text: string }[];
  quote: EmailQuote | null;
  selectedPhotoNotes: readonly string[];
}): { label: string; text: string }[] {
  const kept = input.tasks
    .filter((task) => task.label.trim().toLowerCase() !== "additional work")
    .map((task) => ({ label: task.label, text: task.text }));
  const quoted = input.quote && (input.quote.scope.trim() || input.quote.amount.trim())
    ? invoicePrefillFromQuote(input.quote, "").tasks[0]
    : undefined;
  const withoutQuoted = quoted ? kept.filter((task) => task.label.trim().toLowerCase() !== "price as quoted") : kept;
  const next = quoted ? [quoted, ...withoutQuoted] : withoutQuoted;
  const notes = input.selectedPhotoNotes.map((note) => note.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (notes.length === 0) return next;
  return [...next, { label: "Additional work", text: notes.join("\n") }];
}

export function quoteInvoiceDiff(quote: readonly QuoteLine[], invoiceText: string): { label: string; quote: string; invoice: string }[] {
  const haystack = invoiceText.toLowerCase();
  return quote.flatMap((line) => {
    const label = line.label.trim();
    if (!label) return [];
    const named = haystack.includes(label.toLowerCase());
    const priced = Boolean(line.amount) && invoiceText.includes(line.amount);
    if (named && priced) return [];
    return [{ label, quote: line.amount || "included", invoice: named ? "amount differs" : "missing" }];
  });
}
