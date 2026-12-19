export type DocumentAmount = {
  amountInc: string;
  amountEx: string;
  note: string;
};

const money = /\$\s*([\d,]+(?:\.\d+)?)/;

function figure(text: string): string {
  const match = text.match(money);
  if (!match?.[1]) return "";
  const amount = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(amount) || amount <= 0) return "";
  return amount.toFixed(2);
}

function lineAmount(lines: readonly string[], label: RegExp): string {
  const index = lines.findIndex((line) => label.test(line));
  if (index < 0) return "";
  return figure(lines[index] ?? "") || figure(lines[index + 1] ?? "");
}

function placeholder(text: string): boolean {
  return /\{\{|total_inc_gst|subtotal_ex_gst|gst_amount|balance_incl|deposit_total_incl|project_total_inc_gst/.test(text);
}

/** Reads a total already written on a quote or invoice. Placeholders and blank files stay blank. */
export function amountFromDocumentText(text: string): DocumentAmount {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0 || (placeholder(text) && !/\$\s*\d/.test(text))) return { amountInc: "", amountEx: "", note: "" };

  const options = lines.flatMap((line) => {
    if (!/estimated total/i.test(line) || !/inc\.?\s*gst/i.test(line)) return [];
    const amount = figure(line);
    return amount ? [amount] : [];
  });
  if (options.length >= 2) {
    const low = options.reduce((best, item) => (Number(item) < Number(best) ? item : best));
    const high = options.reduce((best, item) => (Number(item) > Number(best) ? item : best));
    if (low !== high) {
      const money = (value: string) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(value));
      return { amountInc: "", amountEx: "", note: `${money(low)}–${money(high)} inc GST` };
    }
  }

  const share = lineAmount(lines, /property a share/i);
  const balance = lineAmount(lines, /balance due \(incl|amount due now/i);
  const total = lineAmount(lines, /total \(incl\.?\s*gst\)|estimated total \(incl|total fence cost \(incl/i);
  const amountInc = balance || (share && /fence/i.test(text) ? share : "") || total || options[0] || "";
  const amountEx = lineAmount(lines, /balance due \(excl/i) || lineAmount(lines, /subtotal \(excl|estimated total \(excl|total fence cost \(excl|project total \(excl/i);
  if (amountInc) return { amountInc, amountEx, note: "" };
  if (amountEx) return { amountInc: "", amountEx, note: "" };
  return { amountInc: "", amountEx: "", note: "" };
}

export function driveFileId(url: string): string {
  const match = url.match(/\/d\/([a-zA-Z0-9_-]+)/) || url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return match?.[1] ?? "";
}
