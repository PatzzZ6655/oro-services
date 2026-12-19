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

export function amountShown(amountInc: string): string {
  const amount = Number(amountInc);
  if (!amountInc.trim() || !Number.isFinite(amount)) return "Amount missing";
  return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(amount);
}
