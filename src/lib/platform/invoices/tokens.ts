export type InvoiceKind = "general" | "deposit" | "final" | "stage1" | "stage2";

export type InvoiceSource = {
  business: "emoro" | "emporo";
  kind: InvoiceKind;
  customerName: string;
  address: string;
  invoiceId: string;
  issueDate: string;
  dueDate: string;
  /** Notion "Invoice Amount" number. Emoro general uses this for subtotal_ex_gst. */
  amountNumber: string;
  /** Notion "Invoice Amount (Exc.GST)". */
  amountExGst: string;
  amountIncGst: string;
  gst: string;
  halfExGst: string;
  halfGst: string;
  halfIncGst: string;
};

export type TokenFill = { token: string; value: string; notionField: string };

/**
 * Quirks copied from the button scenarios, not corrected.
 * stimated_total is not a replacement token in these ten scenarios, so it is not invented here.
 */
export const taxInvoiceQuirks = [
  "Emoro general fills subtotal_ex_gst from Invoice Amount, not Invoice Amount (Exc.GST).",
  "Emoro deposit writes the 50% inc-GST figure into both deposit_total_incl and balance_incl.",
  "Emoro final and Emporo final append _F to the invoice id. Emporo deposit appends _D.",
  "Emoro deposit uses client_name and invoice_no. The other Emoro types use customer_name and invoice_number.",
] as const;

function fill(token: string, value: string, notionField: string): TokenFill {
  return { token, value, notionField };
}

function shared(input: InvoiceSource, nameToken: string): TokenFill[] {
  return [
    fill(nameToken, input.customerName, "Customer Name (rollup)"),
    fill("property_address", input.address, "Address (rollup)"),
  ];
}

/** One generator for both companies and every tax-invoice button type. */
export function taxInvoiceTokens(input: InvoiceSource): TokenFill[] {
  const { business, kind } = input;
  if (kind === "deposit" && business === "emoro") {
    return [
      ...shared(input, "client_name"),
      fill("invoice_no", input.invoiceId, "Invoice ID"),
      fill("invoice_date", input.issueDate, "Issue Date"),
      fill("deposit_due_date", input.dueDate, "Due Date"),
      fill("project_total_excl", input.amountExGst, "Invoice Amount (Exc.GST)"),
      fill("project_total_incl", input.amountIncGst, "Invoice Amount (inc GST)"),
      fill("deposit_excl", input.halfExGst, "50% Invoice Amount (Exc.GST)"),
      fill("gst_on_deposit", input.halfGst, "50% GST (10%)"),
      fill("deposit_total_incl", input.halfIncGst, "50% Invoice Amount (inc GST)"),
      fill("balance_incl", input.halfIncGst, "50% Invoice Amount (inc GST)"),
    ];
  }
  if (kind === "deposit" && business === "emporo") {
    return [
      ...shared(input, "client_name"),
      fill("invoice_no", `${input.invoiceId}_D`, "Invoice ID"),
      fill("invoice_date", input.issueDate, "Issue Date"),
      fill("deposit_due_date", input.dueDate, "Due Date"),
    ];
  }
  if (kind === "final") {
    return [
      ...shared(input, "customer_name"),
      fill("invoice_number", `${input.invoiceId}_F`, "Invoice ID"),
      fill("invoice_date", input.issueDate, "Issue Date"),
      fill("due_date", input.dueDate, "Due Date"),
      ...(business === "emoro" ? [fill("subtotal_ex_gst", input.amountExGst, "Invoice Amount (Exc.GST)")] : []),
    ];
  }
  if (kind === "stage1" || kind === "stage2") {
    const base = [
      ...shared(input, "customer_name"),
      fill("invoice_number", input.invoiceId, "Invoice ID"),
      fill("invoice_date", input.issueDate, "Issue Date"),
    ];
    if (business === "emporo") return base;
    return [
      ...base.slice(0, 3),
      fill("project_total_ex_gst", input.amountExGst, "Invoice Amount (Exc.GST)"),
      fill("project_gst", input.gst, "GST (10%)"),
      fill("project_total_inc_gst", input.amountIncGst, "Invoice Amount (inc GST)"),
      base[3]!,
    ];
  }
  const general = [
    ...shared(input, "customer_name"),
    fill("invoice_number", input.invoiceId, "Invoice ID"),
    fill("invoice_date", input.issueDate, "Issue Date"),
    fill("due_date", input.dueDate, "Due Date"),
  ];
  if (business === "emporo") return general;
  return [
    ...general,
    fill("total_inc_gst", input.amountIncGst, "Invoice Amount (inc GST)"),
    fill("subtotal_ex_gst", input.amountNumber, "Invoice Amount"),
    fill("gst_amount", input.gst, "GST (10%)"),
  ];
}

export function tokenValue(tokens: readonly TokenFill[], name: string): string {
  return tokens.find((item) => item.token === name)?.value ?? "";
}
