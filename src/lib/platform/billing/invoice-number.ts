import { formatInvoiceNumber, sequenceSeeds, type InvoiceBusiness } from "@/lib/platform/invoices/numbering";

/** The highest EMB_INV_ or EMP_INV_ sequence in these texts. The recorded next number is the floor when nothing higher is found. */
export function highestInvoiceSequence(business: InvoiceBusiness, texts: readonly string[]): number {
  const pattern = business === "emoro" ? /EMB_INV_(\d+)/gi : /EMP_INV_(\d+)/gi;
  let highest = sequenceSeeds[business] - 1;
  for (const text of texts) {
    for (const match of text.matchAll(pattern)) {
      const value = Number(match[1]);
      if (Number.isInteger(value) && value > highest) highest = value;
    }
  }
  return highest;
}

/** The next real number after the highest one seen. Nothing is reserved or written. */
export function nextRealInvoiceNumber(business: InvoiceBusiness, texts: readonly string[]): string {
  return formatInvoiceNumber(business, highestInvoiceSequence(business, texts) + 1);
}

export function realNumberHint(business: InvoiceBusiness, texts: readonly string[]): string {
  return `Next real number would be ${nextRealInvoiceNumber(business, texts)}. It is not used.`;
}
