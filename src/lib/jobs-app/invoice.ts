export const invoiceDraftKey = "oro.jobs.invoice";
export const invoiceDeskDraftKey = "oro.jobs.invoice.desk";

/** Draft isolation by UI entry point, company and normalized job identity. */
export function scopedInvoiceDraftKey(base: string, business: "emoro" | "emporo", jobId: string): string {
  return `${base}:${business}:${jobId.replace(/-/g, "")}`;
}

export const invoiceTypes = ["general", "final", "deposit", "stage1", "stage2"] as const;
export type InvoiceType = (typeof invoiceTypes)[number];

/** Native tax invoices. General is the usual one. Final is added only for a balance. */
export const nativeInvoiceTypes = ["general", "deposit", "stage1", "stage2"] as const;

/** Deposit, Stage 1, or Stage 2 already on the job. A General invoice does not count. */
export function jobHasInstalment(types: readonly string[]): boolean {
  return types.some((type) => type === "deposit" || type === "stage1" || type === "stage2");
}

/** Final (balance) appears only after a deposit or stage invoice. General stays first. */
export function nativeInvoiceTypeList(hasInstalment: boolean): InvoiceType[] {
  return hasInstalment ? [...nativeInvoiceTypes, "final"] : [...nativeInvoiceTypes];
}

export function nativeInvoiceChoiceLabel(type: InvoiceType): string {
  return type === "final" ? "Final (balance)" : invoiceTypeLabel(type);
}

export const notesModes = ["remove", "custom", "append", "keep"] as const;
export type NotesMode = (typeof notesModes)[number];

export const qaChoices = ["remove", "keep"] as const;
export type QaChoice = (typeof qaChoices)[number];

export const amountLayouts = ["combined", "separate", "asQuoted", "callout", "keepAll"] as const;
export type AmountLayout = (typeof amountLayouts)[number];

export type InvoiceTask = { label: string; text: string };

/** Manual entry requires reviewed scope; never promote raw handoff notes into formal wording. */
export function manualInvoiceContentReady(input: {
  invoiceType: InvoiceType;
  primaryObjective: string;
  tasks: readonly InvoiceTask[];
  scopeArea: string;
  depositObjective: string;
}): boolean {
  return Boolean(input.primaryObjective.trim() || input.tasks.some(task => task.text.trim()) ||
    (input.invoiceType === "deposit" && (input.scopeArea.trim() || input.depositObjective.trim())));
}

/** Empty copy waits until the list request has finished. */
export function listPlaceholder(loaded: boolean, count: number): "loading" | "empty" | "ready" {
  if (!loaded) return "loading";
  return count === 0 ? "empty" : "ready";
}

/** A created invoice should not warn when the page is closed. */
export function invoiceLeavePrompt(input: { step: string; docUrl: string; dictation: string; primaryObjective: string }): boolean {
  if (input.step === "ready" || input.docUrl.trim() !== "") return false;
  if (input.step === "type" && input.dictation.trim() === "" && input.primaryObjective.trim() === "") return false;
  return true;
}

export function isInvoiceType(value: unknown): value is InvoiceType {
  return invoiceTypes.includes(value as InvoiceType);
}

export function invoiceTypeLabel(type: InvoiceType): string {
  if (type === "stage1") return "Stage 1";
  if (type === "stage2") return "Stage 2";
  if (type === "final") return "Final";
  if (type === "deposit") return "Deposit";
  return "General";
}

export function invoiceDictationHint(type: InvoiceType): { english: string; chinese: string } {
  if (type === "deposit") {
    return {
      english: "The scope area and the conditions.",
      chinese: "范围，以及要写上的条件。",
    };
  }
  if (type === "stage1" || type === "stage2") {
    return {
      english: "The milestone this invoice covers.",
      chinese: "这一期做到哪一步。",
    };
  }
  return {
    english: "Where, what broke, the cause, the steps, the parts, the test result, how many visits, and anything to flag.",
    chinese: "地点、坏了什么、原因、步骤、配件、测试结果、来了几次、要特别说明的事。",
  };
}

export function isNotesMode(value: unknown): value is NotesMode {
  return notesModes.includes(value as NotesMode);
}

export function isQaChoice(value: unknown): value is QaChoice {
  return qaChoices.includes(value as QaChoice);
}

export function isAmountLayout(value: unknown): value is AmountLayout {
  return amountLayouts.includes(value as AmountLayout);
}

/** Real quote, invoice, and credit-note counters. A TEST number does not match. */
export function isRealDocumentNumber(value: string): boolean {
  const text = value.trim();
  return /^(EMB_Q_|EMP_Q_)\d+$/i.test(text) || /^(EMB|EMP)_(INV|CN)_/i.test(text) || /^(EMB_I_|EMP_I_)\d/i.test(text);
}

/** A TEST job keeps a shadow number it already has. Anything else, including a real number, is replaced. */
export function invoiceNumberForJob(input: { testJob: boolean; requested: string; shadowNumber: string }): string {
  const requested = input.requested.trim();
  if (!input.testJob) return requested;
  if (/^TEST_(INV|CN)_S\d+$/.test(requested)) return requested;
  return input.shadowNumber;
}

export function invoiceNumberToShow(existing: string, typed: string, suggested: string): string {
  return existing.trim() || typed.trim() || suggested.trim();
}

export function existingInvoiceMessage(number: string): string {
  const shown = number.trim() || "the current one";
  return `This job already has a draft invoice (${shown}). Your new wording was not written — open the existing doc to edit it.`;
}

export function amountLayoutLabel(layout: AmountLayout): string {
  if (layout === "asQuoted") return "As quoted";
  if (layout === "keepAll") return "Keep all";
  if (layout === "separate") return "Separate";
  if (layout === "callout") return "Callout";
  return "Combined";
}
