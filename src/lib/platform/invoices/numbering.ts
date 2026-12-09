import { invoiceDueDate } from "@/lib/platform/invoices/tokens";

export type InvoiceBusiness = "emoro" | "emporo";

function invoiceReminderDue(issueDate: string): string {
  return invoiceDueDate(issueDate, "historical") ?? "";
}

export type InvoiceVersion = {
  number: string;
  revision: number;
  amount: string;
  paid: boolean;
  reason: string;
  kind: "invoice" | "credit";
};

export type AuditEntry = {
  who: string;
  what: string;
  why: string;
  when: string;
  number: string;
};

export type NumberLedger = {
  next: Record<InvoiceBusiness, { invoice: number; credit: number }>;
  versions: InvoiceVersion[];
  audit: AuditEntry[];
  /** One base number for a job. Stages add a suffix. They do not take a new number. */
  jobBases: Record<string, string>;
};

/**
 * Pat decided on 30 Nov 2026: each company has its own counter.
 * Emoro's last used number is EMB_INV_0175 (Drive and Notion, 7 Dec 2026), so the next one is never below EMB_INV_0176.
 * Emporo's last used number is EMP_INV_0137, so the next one is never below EMP_INV_0138.
 */
export const sequenceSeeds = { emoro: 176, emporo: 138 } as const;

/** Shadow credit notes use this format. */
export const creditNumberPending = "Credit notes use EMB_CN_0001 and EMP_CN_0001.";

export function emptyLedger(): NumberLedger {
  return {
    next: {
      emoro: { invoice: sequenceSeeds.emoro, credit: 1 },
      emporo: { invoice: sequenceSeeds.emporo, credit: 1 },
    },
    versions: [],
    audit: [],
    jobBases: {},
  };
}

export function formatInvoiceNumber(business: InvoiceBusiness, sequence: number, kind: "invoice" | "credit" = "invoice"): string {
  const prefix = business === "emoro" ? "EMB" : "EMP";
  const mark = kind === "credit" ? "CN" : "INV";
  return `${prefix}_${mark}_${String(sequence).padStart(4, "0")}`;
}

function jobKey(business: InvoiceBusiness, jobId: string): string {
  return `${business}:${jobId}`;
}

function record(ledger: NumberLedger, version: InvoiceVersion, audit: AuditEntry): NumberLedger {
  return { ...ledger, versions: [...ledger.versions, version], audit: [...ledger.audit, audit] };
}

type Claim = { ok: true; ledger: NumberLedger; number: string } | { ok: false; ledger: NumberLedger; number: string; reason: string };

/** The next number is refused when platform.invoices already has it. The counter stays put, so the gap is not skipped in silence. */
function claim(ledger: NumberLedger, business: InvoiceBusiness, kind: "invoice" | "credit", taken: ReadonlySet<string>): Claim {
  const current = ledger.next[business][kind];
  const number = formatInvoiceNumber(business, current, kind);
  const usedHere = ledger.versions.some((item) => item.number === number);
  if (taken.has(number) || usedHere) {
    const reason = taken.has(number) ? `${number} is already in platform.invoices` : `${number} is already used`;
    return { ok: false, ledger, number, reason };
  }
  return {
    ok: true,
    number,
    ledger: {
      ...ledger,
      next: { ...ledger.next, [business]: { ...ledger.next[business], [kind]: current + 1 } },
    },
  };
}

export type IssueResult = { ok: true; ledger: NumberLedger; number: string; created: boolean } | { ok: false; ledger: NumberLedger; number: string; reason: string };

/**
 * Issues the job's base number. A later call for the same job returns that base.
 * Deposit, stage, and final docs add _D, _S1, _S2, or _F to this base. They do not take a new number.
 * allowNew is only for a replacement invoice after a credit note.
 */
function shadowIssued(ledger: NumberLedger, prefix: string): string {
  const used = ledger.versions.filter((item) => item.number.startsWith(prefix)).length + 1;
  return `${prefix}${String(used).padStart(3, "0")}`;
}

export function issueInvoice(ledger: NumberLedger, input: { business: InvoiceBusiness; jobId: string; amount: string; who: string; when: string; why: string; taken?: ReadonlySet<string>; allowNew?: boolean; testJob?: boolean }): IssueResult {
  const key = jobKey(input.business, input.jobId);
  const existing = ledger.jobBases[key];
  if (existing && !input.allowNew) return { ok: true, ledger, number: existing, created: false };
  if (input.testJob) {
    const number = shadowIssued(ledger, "TEST_INV_S");
    const recorded = record(ledger, { number, revision: 1, amount: input.amount, paid: false, reason: input.why, kind: "invoice" }, {
      who: input.who,
      what: "issue",
      why: input.why,
      when: input.when,
      number,
    });
    return { ok: true, created: true, number, ledger: { ...recorded, jobBases: { ...recorded.jobBases, [key]: number } } };
  }
  const claimed = claim(ledger, input.business, "invoice", input.taken ?? new Set());
  if (!claimed.ok) return { ok: false, ledger, number: claimed.number, reason: claimed.reason };
  const recorded = record(claimed.ledger, { number: claimed.number, revision: 1, amount: input.amount, paid: false, reason: input.why, kind: "invoice" }, {
    who: input.who,
    what: "issue",
    why: input.why,
    when: input.when,
    number: claimed.number,
  });
  return { ok: true, created: true, number: claimed.number, ledger: { ...recorded, jobBases: { ...recorded.jobBases, [key]: claimed.number } } };
}

/** An unpaid invoice keeps its number. The old revision stays. */
export function reviseUnpaid(ledger: NumberLedger, input: { number: string; amount: string; reason: string; who: string; when: string }): NumberLedger {
  const previous = ledger.versions.filter((item) => item.number === input.number && item.kind === "invoice");
  const latest = previous[previous.length - 1];
  if (!latest || latest.paid) return ledger;
  return record(ledger, { number: input.number, revision: latest.revision + 1, amount: input.amount, paid: false, reason: input.reason, kind: "invoice" }, {
    who: input.who,
    what: "revise",
    why: input.reason,
    when: input.when,
    number: input.number,
  });
}

/** A paid invoice is not edited. A credit note takes the next credit number, and a replacement invoice takes the next invoice number. */
export function creditPaid(ledger: NumberLedger, input: { number: string; jobId: string; replacementAmount: string; reason: string; who: string; when: string; business: InvoiceBusiness; taken?: ReadonlySet<string>; basReported?: boolean; testJob?: boolean }): { ledger: NumberLedger; credit: string; replacement: string } | null {
  const latest = ledger.versions.filter((item) => item.number === input.number && item.kind === "invoice").at(-1);
  if (!latest || !(latest.paid || input.basReported)) return null;
  if (input.testJob) {
    const creditNumber = shadowIssued(ledger, "TEST_CN_S");
    const credited = record(ledger, { number: creditNumber, revision: 1, amount: latest.amount, paid: true, reason: input.reason, kind: "credit" }, {
      who: input.who,
      what: "credit",
      why: input.reason,
      when: input.when,
      number: creditNumber,
    });
    const replacement = issueInvoice(credited, { business: input.business, jobId: input.jobId, amount: input.replacementAmount, who: input.who, when: input.when, why: input.reason, taken: input.taken, allowNew: true, testJob: true });
    if (!replacement.ok) return null;
    return { ledger: replacement.ledger, credit: creditNumber, replacement: replacement.number };
  }
  const taken = input.taken ?? new Set();
  const credit = claim(ledger, input.business, "credit", taken);
  if (!credit.ok) return null;
  const credited = record(credit.ledger, { number: credit.number, revision: 1, amount: latest.amount, paid: true, reason: input.reason, kind: "credit" }, {
    who: input.who,
    what: "credit",
    why: input.reason,
    when: input.when,
    number: credit.number,
  });
  const replacement = issueInvoice(credited, { business: input.business, jobId: input.jobId, amount: input.replacementAmount, who: input.who, when: input.when, why: input.reason, taken, allowNew: true });
  if (!replacement.ok) return null;
  return { ledger: replacement.ledger, credit: credit.number, replacement: replacement.number };
}

export type AmountEditPlan = {
  version: InvoiceVersion | null;
  creditNumber: string;
  replacementNumber: string;
  pdf: string;
  quickbooks: string;
  reminder: string;
};

/** Shows the records and the updates that would follow. No file is written and QuickBooks is not called. */
export function editAmountPlan(ledger: NumberLedger, input: { business: InvoiceBusiness; jobId: string; number: string; newAmount: string; reason: string; who: string; when: string; reminderSent: boolean; taken?: ReadonlySet<string>; basReported?: boolean; issueDate?: string; testJob?: boolean }): { ledger: NumberLedger; plan: AmountEditPlan } {
  const latest = ledger.versions.filter((item) => item.number === input.number && item.kind === "invoice").at(-1);
  if (!latest) {
    return {
      ledger,
      plan: { version: null, creditNumber: "", replacementNumber: "", pdf: "No invoice to edit.", quickbooks: "No QuickBooks change.", reminder: "No reminder change." },
    };
  }
  const due = input.issueDate ? invoiceReminderDue(input.issueDate) : "";
  const reminderAmount = `The reminder uses ${input.newAmount} ex GST${due ? ` and is overdue on ${due}` : ""}. The reminder sender is not called.`;
  if (!(latest.paid || input.basReported)) {
    const next = reviseUnpaid(ledger, { number: input.number, amount: input.newAmount, reason: input.reason, who: input.who, when: input.when });
    const version = next.versions.at(-1) ?? null;
    return {
      ledger: next,
      plan: {
        version,
        creditNumber: "",
        replacementNumber: "",
        pdf: `Would fill a new PDF for ${input.number} revision ${version?.revision ?? ""}. The old PDF stays. Nothing is copied in Drive.`,
        quickbooks: `Would update the open QuickBooks invoice ${input.number} to ${input.newAmount}. QuickBooks is not called.`,
        reminder: input.reminderSent ? "The reminder was already sent, so it would not be sent again." : reminderAmount,
      },
    };
  }
  const credited = creditPaid(ledger, { ...input, replacementAmount: input.newAmount, testJob: input.testJob });
  return {
    ledger: credited?.ledger ?? ledger,
    plan: {
      version: credited?.ledger.versions.at(-1) ?? null,
      creditNumber: credited?.credit ?? "",
      replacementNumber: credited?.replacement ?? "",
      pdf: "Would fill a credit note and, if a replacement is needed, a new invoice PDF. Nothing is copied in Drive.",
      quickbooks: "Would record a credit and a new invoice in QuickBooks. QuickBooks is not called.",
      reminder: `The paid or BAS-reported invoice is not reminded again. A replacement would use ${input.newAmount} ex GST and its own issue-plus-45 date. The reminder sender is not called.`,
    },
  };
}
