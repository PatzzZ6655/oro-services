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
