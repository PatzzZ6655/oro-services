import { formatInvoiceNumber, sequenceSeeds, type InvoiceBusiness } from "@/lib/platform/invoices/numbering";

/**
 * Highest sequence already used. Drive names, Notion titles, and the copy counter are all candidates.
 * The copy counter is never used on its own: a stale next of 170 cannot pull the next number backwards.
 * sequenceNext is the next number that counter would hand out.
 */
export function highestInvoiceSequence(business: InvoiceBusiness, texts: readonly string[], sequenceNext = 0): number {
  const pattern = business === "emoro" ? /EMB_INV_(\d+)/gi : /EMP_INV_(\d+)/gi;
  let highest = sequenceSeeds[business] - 1;
  for (const text of texts) {
    for (const match of text.matchAll(pattern)) {
      const value = Number(match[1]);
      if (Number.isInteger(value) && value > highest) highest = value;
    }
  }
  const fromSequence = Math.floor(sequenceNext) - 1;
  if (Number.isInteger(fromSequence) && fromSequence > highest) highest = fromSequence;
  return highest;
}

/** The next real number after the highest one seen. Nothing is reserved or written. */
export function nextRealInvoiceNumber(business: InvoiceBusiness, texts: readonly string[], sequenceNext = 0): string {
  return formatInvoiceNumber(business, highestInvoiceSequence(business, texts, sequenceNext) + 1);
}

/** Highest TEST_INV_S sequence already used in the supplied titles. */
export function highestTestInvoiceSequence(texts: readonly string[]): number {
  let highest = 0;
  for (const text of texts) {
    for (const match of text.matchAll(/TEST_INV_S(\d+)/gi)) {
      const value = Number(match[1]);
      if (Number.isInteger(value) && value > highest) highest = value;
    }
  }
  return highest;
}

export function realNumberHint(business: InvoiceBusiness, texts: readonly string[], sequenceNext = 0): string {
  return `Next real number would be ${nextRealInvoiceNumber(business, texts, sequenceNext)}. It is not used.`;
}
