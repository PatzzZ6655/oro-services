function asAmount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.replace(/[$,\s]/g, ""));
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function fromUnknown(value: unknown): number | null {
  const direct = asAmount(value);
  if (direct != null) return direct;
  if (!value || typeof value !== "object") return null;
  const row = value as {
    number?: unknown;
    formula?: { number?: unknown; string?: unknown };
    rollup?: { number?: unknown; array?: unknown[] };
  };
  const formula = asAmount(row.formula?.number) ?? asAmount(row.formula?.string);
  if (formula != null) return formula;
  const own = asAmount(row.number);
  if (own != null) return own;
  const rolled = asAmount(row.rollup?.number);
  if (rolled != null) return rolled;
  for (const item of row.rollup?.array ?? []) {
    const found = fromUnknown(item);
    if (found != null) return found;
  }
  return null;
}

/** Reads a Notion number, formula, or rollup amount. Blank stays blank. */
export function notionMoney(value: unknown): string {
  const amount = fromUnknown(value);
  if (amount == null) return "";
  return amount.toFixed(2);
}

function incGst(exGst: string): string {
  const amount = Number(exGst);
  if (!exGst || !Number.isFinite(amount)) return "";
  return (amount * 1.1).toFixed(2);
}

/** Quote inc GST, or the ex GST amount plus GST when the formula is blank. */
export function quoteAmountInc(properties: Record<string, unknown>): string {
  return notionMoney(properties["Quoted Amount (inc GST)"]) || incGst(notionMoney(properties["Quoted Amount"]));
}

/** Invoice inc GST. Deposit and stage rows use the half amount when that is the stored figure. */
export function invoiceAmountInc(properties: Record<string, unknown>, invoiceType = ""): string {
  const full = notionMoney(properties["Invoice Amount (inc GST)"]) || incGst(notionMoney(properties["Invoice Amount (Exc.GST)"]));
  const half = notionMoney(properties["50% Invoice Amount (inc GST)"]) || incGst(notionMoney(properties["50% Invoice Amount (Exc.GST)"]));
  if ((invoiceType === "deposit" || invoiceType === "stage1" || invoiceType === "stage2") && half) return half;
  return full || half;
}

export function amountShown(amountInc: string, amountEx = "", amountNote = ""): string {
  const money = (value: string) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(value));
  const inc = Number(amountInc);
  if (amountInc.trim() && Number.isFinite(inc)) return money(amountInc);
  if (amountNote.trim()) return amountNote.trim();
  const ex = Number(amountEx);
  if (amountEx.trim() && Number.isFinite(ex)) return `${money(amountEx)} ex GST`;
  return "Amount missing";
}

export function invoiceMoneySummary(rows: readonly { chip: string; paidAt: string; amountInc: string; amountNote?: string; status?: string }[]): {
  unpaid: string;
  overdue: string;
  missing: number;
  ranged: number;
} {
  const money = (value: number) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(value);
  let unpaid = 0;
  let overdue = 0;
  let missing = 0;
  let ranged = 0;
  for (const row of rows) {
    // Money owed is issued/sent unpaid invoices, not drafts, written-off debt,
    // refunds or already paid history. Missing amounts count only in that queue.
    if (row.paidAt.trim() || !["Sent", "Overdue"].includes(row.chip) ||
      /^(?:paid|bad debt|refund|void|cancel|credit|written.off)/i.test((row.status ?? "").trim())) continue;
    const amount = Number(row.amountInc);
    const known = row.amountInc.trim() !== "" && Number.isFinite(amount);
    if (!known) {
      if ((row.amountNote ?? "").trim()) ranged += 1;
      else missing += 1;
      continue;
    }
    unpaid += amount;
    if (row.chip === "Overdue") overdue += amount;
  }
  return { unpaid: money(unpaid), overdue: money(overdue), missing, ranged };
}
