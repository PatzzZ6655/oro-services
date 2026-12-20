export type DocumentAmount = {
  amountInc: string;
  amountEx: string;
  note: string;
  source: string;
};

const money = /\$\s*([\d,]+(?:\.\d+)?)/g;

function figures(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(money)) {
    const amount = Number((match[1] ?? "").replace(/,/g, ""));
    if (Number.isFinite(amount) && amount > 0) found.push(amount.toFixed(2));
  }
  return found;
}

function figure(text: string): string {
  return figures(text)[0] ?? "";
}

function lineAmount(lines: readonly string[], label: RegExp): { amount: string; source: string } {
  const index = lines.findIndex((line) => label.test(line));
  if (index < 0) return { amount: "", source: "" };
  const onLine = figure(lines[index] ?? "");
  if (onLine) return { amount: onLine, source: lines[index] ?? "" };
  const next = figure(lines[index + 1] ?? "");
  return next ? { amount: next, source: `${lines[index]} ${lines[index + 1]}` } : { amount: "", source: "" };
}

function placeholder(text: string): boolean {
  return /\{\{|total_inc_gst|subtotal_ex_gst|gst_amount|balance_incl|deposit_total_incl|project_total_inc_gst/.test(text);
}

function moneyLabel(value: string): string {
  return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(value));
}

/** Reads the amount this document itself asks to be paid. Project totals and other stages stay unused. */
export function amountFromDocumentText(text: string): DocumentAmount {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const empty = { amountInc: "", amountEx: "", note: "", source: "" };
  if (lines.length === 0 || (placeholder(text) && !/\$\s*\d/.test(text))) return empty;

  const optionAmounts = lines.flatMap((line) => {
    if (!/estimated total/i.test(line) || !/incl?\.?\s*gst/i.test(line)) return [];
    return figures(line);
  });
  if (optionAmounts.length >= 2) {
    const low = optionAmounts.reduce((best, item) => (Number(item) < Number(best) ? item : best));
    const high = optionAmounts.reduce((best, item) => (Number(item) > Number(best) ? item : best));
    if (low !== high) return { amountInc: "", amountEx: "", note: `${moneyLabel(low)}–${moneyLabel(high)} inc GST`, source: "Estimated Total option lines" };
  }

  const payable = [
    lineAmount(lines, /deposit total \(incl/i),
    lineAmount(lines, /amount due this stage/i),
    lineAmount(lines, /balance due \(incl/i),
    lineAmount(lines, /total \(incl\.?\s*gst\).*amount due|amount due.*total \(incl/i),
    lineAmount(lines, /estimated total \(incl?/i),
    lineAmount(lines, /total fence cost \(incl/i),
  ].find((item) => item.amount);
  const share = lineAmount(lines, /property a share/i);
  const chosen = share.amount && /fence/i.test(text) && /property a share/i.test(text) ? share : payable;
  const amountEx = lineAmount(lines, /deposit amount requested \(excl/i).amount
    || lineAmount(lines, /balance due \(excl/i).amount
    || lineAmount(lines, /subtotal \(excl|estimated total \(excl/i).amount;
  if (chosen?.amount) return { amountInc: chosen.amount, amountEx, note: "", source: chosen.source };
  if (optionAmounts[0]) return { amountInc: optionAmounts[0], amountEx, note: "", source: "Estimated Total" };
  const incGstLines = lines.filter((line) => /inc\.?\s*gst/i.test(line));
  const incGstAmounts = [...new Set(incGstLines.flatMap((line) => figures(line)))];
  if (incGstAmounts.length === 1) return { amountInc: incGstAmounts[0]!, amountEx, note: "", source: incGstLines.find((line) => figures(line).includes(incGstAmounts[0]!)) ?? "Inc GST line" };
  if (amountEx) return { amountInc: "", amountEx, note: "", source: "ex GST line" };
  return empty;
}

export function driveFileId(url: string): string {
  const match = url.match(/\/d\/([a-zA-Z0-9_-]+)/) || url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return match?.[1] ?? "";
}

/** Stored quote amounts are excluding GST. Prefer a document ex-GST total, otherwise convert the inc-GST total. */
export function quotedAmountExFromDocument(amountInc: string, amountEx = ""): string {
  const stated = Number(amountEx.trim());
  if (amountEx.trim() && Number.isFinite(stated) && stated > 0) return stated.toFixed(2);
  const inc = Number(amountInc.trim());
  if (!Number.isFinite(inc) || inc <= 0) return "";
  return (inc / 1.1).toFixed(2);
}
