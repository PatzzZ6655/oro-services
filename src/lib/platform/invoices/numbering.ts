export type InvoiceBusiness = "emoro" | "emporo";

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
};

export function emptyLedger(start = 1): NumberLedger {
  return {
    next: {
      emoro: { invoice: start, credit: start },
      emporo: { invoice: start, credit: start },
    },
    versions: [],
    audit: [],
  };
}

export function formatInvoiceNumber(business: InvoiceBusiness, sequence: number, kind: "invoice" | "credit" = "invoice"): string {
  const prefix = business === "emoro" ? "EMB" : "EMP";
  const mark = kind === "credit" ? "C" : "I";
  return `${prefix}_${mark}_${String(sequence).padStart(6, "0")}`;
}

function take(ledger: NumberLedger, business: InvoiceBusiness, kind: "invoice" | "credit"): { ledger: NumberLedger; number: string } {
  const current = ledger.next[business][kind];
  const number = formatInvoiceNumber(business, current, kind);
  return {
    number,
    ledger: {
      ...ledger,
      next: {
        ...ledger.next,
        [business]: { ...ledger.next[business], [kind]: current + 1 },
      },
    },
  };
}

function record(ledger: NumberLedger, version: InvoiceVersion, audit: AuditEntry): NumberLedger {
  return { ...ledger, versions: [...ledger.versions, version], audit: [...ledger.audit, audit] };
}

/** The next number is used once. Nothing is deleted or issued again. */
export function issueInvoice(ledger: NumberLedger, input: { business: InvoiceBusiness; amount: string; who: string; when: string; why: string }): { ledger: NumberLedger; number: string } {
  const taken = take(ledger, input.business, "invoice");
  return {
    number: taken.number,
    ledger: record(taken.ledger, { number: taken.number, revision: 1, amount: input.amount, paid: false, reason: input.why, kind: "invoice" }, {
      who: input.who,
      what: "issue",
      why: input.why,
      when: input.when,
      number: taken.number,
    }),
  };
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
export function creditPaid(ledger: NumberLedger, input: { number: string; replacementAmount: string; reason: string; who: string; when: string; business: InvoiceBusiness }): { ledger: NumberLedger; credit: string; replacement: string } | null {
  const latest = ledger.versions.filter((item) => item.number === input.number && item.kind === "invoice").at(-1);
  if (!latest?.paid) return null;
  const credit = take(ledger, input.business, "credit");
  const credited = record(credit.ledger, { number: credit.number, revision: 1, amount: latest.amount, paid: true, reason: input.reason, kind: "credit" }, {
    who: input.who,
    what: "credit",
    why: input.reason,
    when: input.when,
    number: credit.number,
  });
  const replacement = issueInvoice(credited, { business: input.business, amount: input.replacementAmount, who: input.who, when: input.when, why: input.reason });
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
export function editAmountPlan(ledger: NumberLedger, input: { business: InvoiceBusiness; number: string; newAmount: string; reason: string; who: string; when: string; reminderSent: boolean }): { ledger: NumberLedger; plan: AmountEditPlan } {
  const latest = ledger.versions.filter((item) => item.number === input.number && item.kind === "invoice").at(-1);
  if (!latest) {
    return {
      ledger,
      plan: { version: null, creditNumber: "", replacementNumber: "", pdf: "No invoice to edit.", quickbooks: "No QuickBooks change.", reminder: "No reminder change." },
    };
  }
  if (!latest.paid) {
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
        reminder: input.reminderSent ? "The reminder was already sent, so it would not be sent again." : "A later reminder would use this same invoice number.",
      },
    };
  }
  const credited = creditPaid(ledger, { ...input, replacementAmount: input.newAmount });
  return {
    ledger: credited?.ledger ?? ledger,
    plan: {
      version: credited?.ledger.versions.at(-1) ?? null,
      creditNumber: credited?.credit ?? "",
      replacementNumber: credited?.replacement ?? "",
      pdf: "Would fill a credit note and, if a replacement is needed, a new invoice PDF. Nothing is copied in Drive.",
      quickbooks: "Would record a credit and a new invoice in QuickBooks. QuickBooks is not called.",
      reminder: "The paid invoice is not reminded again. A replacement invoice would wait for its own due date.",
    },
  };
}
