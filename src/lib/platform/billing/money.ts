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
