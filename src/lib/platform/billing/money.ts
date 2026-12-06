import { deriveMoney } from "@/lib/platform/invoices/tokens";

/** GST is 10% of the ex-GST cents, rounded half-up. */
export function splitGst(exCents: number): { ex: number; gst: number; inc: number } {
  const ex = Math.max(0, Math.trunc(exCents));
  const gst = Math.round(ex / 10);
  return { ex, gst, inc: ex + gst };
}

function toCents(amountEx: number): number {
  if (!Number.isFinite(amountEx) || amountEx < 0) return 0;
  const [whole, frac = ""] = amountEx.toFixed(4).split(".");
  const head = Number(frac.slice(0, 2).padEnd(2, "0"));
  const roundUp = Number(frac[2] ?? "0") >= 5;
  return Number(whole) * 100 + head + (roundUp ? 1 : 0);
}

function formatCents(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

/** Ex-GST dollars to ex, GST, and inc-GST, in cents. */
export function fromEx(amountEx: number): { ex: string; gst: string; inc: string } {
  const split = splitGst(toCents(amountEx));
  return { ex: formatCents(split.ex), gst: formatCents(split.gst), inc: formatCents(split.inc) };
}

function quoteFigure(value: string): string {
  const [whole, frac] = value.split(".");
  const grouped = Number(whole).toLocaleString("en-AU");
  return frac === "00" ? grouped : `${grouped}.${frac}`;
}

/** Dollars in the quote, with or without a dollar sign, as cents. */
export function moneyCents(value: string): number | null {
  const trimmed = value.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  const head = Number(frac.slice(0, 2).padEnd(2, "0"));
  const roundUp = Number(frac[2] ?? "0") >= 5;
  return Number(whole) * 100 + head + (roundUp ? 1 : 0);
}

export function sameMoney(left: string, right: string): boolean {
  const a = moneyCents(left);
  const b = moneyCents(right);
  return a !== null && a === b;
}

function figureFromCents(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

/** Half of the incl-GST total, in cents. The final payment is the remainder, so the two add up. */
export function inclHalf(amountInc: string): { depositInc: string; finalInc: string } | null {
  const cents = moneyCents(amountInc);
  if (cents === null) return null;
  const deposit = Math.round(cents / 2);
  return { depositInc: figureFromCents(deposit), finalInc: figureFromCents(cents - deposit) };
}

/**
 * Rewrite deposit and final only when the Doc still has an automatic 50% split
 * from a saved total. A hand-edited pair does not match that split and is kept.
 */
export function depositFinalDecision(input: { docDeposit: string; docFinal: string; previousAmounts: readonly string[]; nextInc: string; labeledHalf?: boolean }): { depositInc: string; finalInc: string; rewrite: boolean } {
  const next = inclHalf(input.nextInc);
  const kept = { depositInc: input.docDeposit, finalInc: input.docFinal, rewrite: false };
  if (!next) return kept;
  const matchesNext = sameMoney(input.docDeposit, next.depositInc) && sameMoney(input.docFinal, next.finalInc);
  if (matchesNext) return { ...next, rewrite: false };
  const previous = input.previousAmounts
    .map((amount) => inclHalf(amount))
    .find((split) => split && sameMoney(input.docDeposit, split.depositInc) && sameMoney(input.docFinal, split.finalInc));
  const staleHalfLabel = input.labeledHalf === true && sameMoney(input.docDeposit, input.docFinal) && moneyCents(input.docDeposit) !== null;
  if (!previous && !staleHalfLabel) return kept;
  return { depositInc: next.depositInc, finalInc: next.finalInc, rewrite: true };
}

const derivedTotal = /Total:\s*\$[\d,]+(?:\.\d+)?\s*including GST\.?/g;

/** Replaces a generated total sentence. Other wording stays. */
export function replaceDerivedTotals(value: unknown, priceLine: string): unknown {
  if (typeof value === "string") return priceLine ? value.replace(derivedTotal, priceLine) : value;
  if (Array.isArray(value)) return value.map((item) => replaceDerivedTotals(item, priceLine));
  if (!value || typeof value !== "object") return value;
  const next: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) next[key] = replaceDerivedTotals(item, priceLine);
  return next;
}

/** The note under the totals, for example Total: $330.00 including GST. */
export function quotePriceLine(amountEx: string): string {
  const money = deriveMoney(amountEx.replace(/[$,]/g, "").trim());
  if (!money) return "";
  const [whole, frac] = money.inc.split(".");
  return `Total: $${Number(whole).toLocaleString("en-AU")}.${frac} including GST.`;
}

/** The figures a one-price quote prints: ex GST, inc GST, and the 50% deposit split. */
export function quoteMoneyFields(amountEx: string): { ex: string; inc: string; depositInc: string; finalInc: string } | null {
  const money = deriveMoney(amountEx.replace(/[$,]/g, "").trim());
  if (!money) return null;
  return { ex: quoteFigure(money.ex), inc: quoteFigure(money.inc), depositInc: quoteFigure(money.halfInc), finalInc: quoteFigure(money.halfInc) };
}

/** The 50% deposit split already used by the tax invoice tokens. */
export function depositSplit(amountEx: string): { halfEx: string; halfGst: string; halfInc: string } | null {
  const money = deriveMoney(amountEx);
  if (!money) return null;
  return { halfEx: money.halfEx, halfGst: money.halfGst, halfInc: money.halfInc };
}
