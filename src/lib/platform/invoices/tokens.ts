export type InvoiceKind = "general" | "deposit" | "final" | "stage1" | "stage2";

export type InvoiceBusiness = "emoro" | "emporo";

export type InvoiceSource = {
  business: InvoiceBusiness;
  kind: InvoiceKind;
  customerName: string;
  address: string;
  /** Base number only, for example EMB_INV_0037. The stage suffix is not part of this. */
  invoiceId: string;
  issueDate: string;
  /** Ex-GST amount. Required. GST, the inc-GST total, and the 50% deposit split are derived. */
  amountExGst: string;
  /** Printed into {{scope_area}}. An empty value leaves the placeholder, and the doc is not issued. */
  scopeArea?: string;
};

export type TokenFill = { token: string; value: string; notionField: string };

export const stageSuffix: Record<InvoiceKind, string> = {
  general: "",
  deposit: "_D",
  stage1: "_S1",
  stage2: "_S2",
  final: "_F",
};

/**
 * The placeholder already ends with the stage suffix, so the value is the base.
 * Emoro deposit template contains invoice_no_D.
 * Stage templates contain invoice_number_S1 or invoice_number_S2.
 * Emoro final template 1H1y1axD contains invoice_number_F.
 * Emporo deposit and Emporo final placeholders do not include the suffix.
 */
export function templateAlreadyHasSuffix(business: InvoiceBusiness, kind: InvoiceKind): boolean {
  if (kind === "stage1" || kind === "stage2") return true;
  return business === "emoro" && (kind === "deposit" || kind === "final");
}

export function printedInvoiceNumber(base: string, kind: InvoiceKind): string {
  return `${base}${stageSuffix[kind]}`;
}

/** Value written into the number token so the page shows the suffix once. */
export function numberTokenValue(business: InvoiceBusiness, kind: InvoiceKind, base: string): string {
  return templateAlreadyHasSuffix(business, kind) ? base : printedInvoiceNumber(base, kind);
}

/**
 * Live Make bugs. The platform does not copy them. Make itself is not changed.
 * Emoro final scenario 5974576 appends _F, and template 1H1y1axD already has
 * invoice_number_F, so the live doc prints EMB_INV_0038_F_F.
 * Emoro general reads subtotal_ex_gst from Invoice Amount. That field does not
 * exist, so Make leaves the subtotal blank. The real field is Invoice Amount (Exc.GST).
 */
export const makeBugs = [
  "Emoro final scenario 5974576 appends _F while template 1H1y1axD already contains invoice_number_F, so live Make prints EMB_INV_0038_F_F. The platform writes the base only and prints the suffix once. Make is not changed.",
  "Emoro general maps subtotal_ex_gst from Invoice Amount, which is not a field, so the subtotal is always blank. The platform uses Invoice Amount (Exc.GST).",
] as const;

export const taxInvoiceQuirks = [
  "Emoro deposit writes the 50% inc-GST figure into both deposit_total_incl and balance_incl.",
  "Emoro deposit uses client_name and invoice_no. The other Emoro types use customer_name and invoice_number.",
] as const;

/** Rows in the copied invoices that are data, not generator bugs. */
export const dataExceptions = [
  "Rows titled Invoice are placeholders.",
  "EMB_IVN_0004 uses a typo prefix.",
  "Some addresses have a trailing space.",
  "Seven invoice docs are missing from the Draft folders.",
  "The EMB_INV_0010 deposit doc was filed without _D.",
] as const;

export type DerivedMoney = {
  ex: string;
  gst: string;
  inc: string;
  halfEx: string;
  halfGst: string;
  halfInc: string;
};

function parseCents(value: string): number | null {
  const trimmed = value.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0").slice(0, 2));
}

function formatCents(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

/** GST is 10% of the ex-GST amount. The deposit split is half of that amount, then 10% GST on the half. */
export function deriveMoney(amountExGst: string): DerivedMoney | null {
  const cents = parseCents(amountExGst);
  if (cents === null) return null;
  const gst = Math.round((cents * 10) / 100);
  const halfEx = Math.round(cents / 2);
  const halfGst = Math.round((halfEx * 10) / 100);
  return {
    ex: formatCents(cents),
    gst: formatCents(gst),
    inc: formatCents(cents + gst),
    halfEx: formatCents(halfEx),
    halfGst: formatCents(halfGst),
    halfInc: formatCents(halfEx + halfGst),
  };
}

/** Current invoices use issue + 30 days. Issue + 45 is only for a historical compare. The formula changed on 29 Nov. */
export function invoiceDueDate(issueDate: string, policy: "current" | "historical"): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(issueDate.trim());
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  date.setUTCDate(date.getUTCDate() + (policy === "historical" ? 45 : 30));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function fill(token: string, value: string, notionField: string): TokenFill {
  return { token, value, notionField };
}

function moneyTokens(kind: InvoiceKind, money: DerivedMoney): TokenFill[] {
  if (kind === "deposit") {
    return [
      fill("project_total_excl", money.ex, "Invoice Amount (Exc.GST)"),
      fill("project_total_incl", money.inc, "Invoice Amount (inc GST)"),
      fill("deposit_excl", money.halfEx, "50% Invoice Amount (Exc.GST)"),
      fill("gst_on_deposit", money.halfGst, "50% GST (10%)"),
      fill("deposit_total_incl", money.halfInc, "50% Invoice Amount (inc GST)"),
      fill("balance_incl", money.halfInc, "50% Invoice Amount (inc GST)"),
    ];
  }
  if (kind === "stage1" || kind === "stage2") {
    return [
      fill("project_total_ex_gst", money.ex, "Invoice Amount (Exc.GST)"),
      fill("project_gst", money.gst, "GST (10%)"),
      fill("project_total_inc_gst", money.inc, "Invoice Amount (inc GST)"),
    ];
  }
  return [
    fill("total_inc_gst", money.inc, "Invoice Amount (inc GST)"),
    fill("subtotal_ex_gst", money.ex, "Invoice Amount (Exc.GST)"),
    fill("gst_amount", money.gst, "GST (10%)"),
  ];
}

/** Tokens for one company and one invoice type. Amount tokens are filled for Emporo as well as Emoro. */
export function taxInvoiceTokens(input: InvoiceSource): TokenFill[] {
  const money = deriveMoney(input.amountExGst);
  const due = invoiceDueDate(input.issueDate, "current") ?? "";
  const nameToken = input.kind === "deposit" ? "client_name" : "customer_name";
  const numberToken = input.kind === "deposit" ? "invoice_no" : "invoice_number";
  const dueToken = input.kind === "deposit" ? "deposit_due_date" : "due_date";
  const tokens: TokenFill[] = [
    fill(nameToken, input.customerName, "Customer Name (rollup)"),
    fill("property_address", input.address.trim(), "Address (rollup)"),
    fill(numberToken, numberTokenValue(input.business, input.kind, input.invoiceId), "Invoice ID"),
  ];
  const dated = input.kind === "stage1" || input.kind === "stage2";
  if (!dated) tokens.push(fill("invoice_date", input.issueDate, "Issue Date"), fill(dueToken, due, "Due Date"));
  if (money) tokens.push(...moneyTokens(input.kind, money));
  if (dated) tokens.push(fill("invoice_date", input.issueDate, "Issue Date"));
  if (input.scopeArea?.trim()) tokens.push(fill("scope_area", input.scopeArea.trim(), "Scope area"));
  return tokens;
}

export function tokenValue(tokens: readonly TokenFill[], name: string): string {
  return tokens.find((item) => item.token === name)?.value ?? "";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replaces {{token}} and a bare token. A bare token is not replaced inside an unfilled {{...}}. */
export function applyTokens(template: string, tokens: readonly TokenFill[]): string {
  const ordered = [...tokens].filter((item) => item.value.trim()).sort((left, right) => right.token.length - left.token.length);
  let text = template;
  for (const token of ordered) {
    text = text.replaceAll(`{{${token.token}}}`, token.value);
    text = text.replace(new RegExp(`(?<!\\{\\{)${escapeRegExp(token.token)}`, "g"), () => token.value);
  }
  return text;
}

export function leftoverPlaceholders(text: string): string[] {
  return [...text.matchAll(/\{\{[^}]+\}\}/g)].map((match) => match[0]);
}

/**
 * Amount is required. A template that still contains {{...}} is not issued.
 * scope_area is filled when the caller has it, and left as a placeholder when they do not.
 */
export function issueDocument(template: string, input: InvoiceSource): { ok: true; text: string; printed: string } | { ok: false; missing: string[] } {
  if (!deriveMoney(input.amountExGst)) return { ok: false, missing: ["amount"] };
  const text = applyTokens(template, taxInvoiceTokens(input));
  const missing = leftoverPlaceholders(text);
  if (missing.length > 0) return { ok: false, missing };
  return { ok: true, text, printed: printedInvoiceNumber(input.invoiceId, input.kind) };
}
