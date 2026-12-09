import type { Query } from "@/lib/jobs/queries";
import type { InvoiceBusiness } from "@/lib/platform/invoices/numbering";

/** The copy counter, or 0 when that table cannot be read. It is one input to the max, not the number itself. */
export async function readSequenceNext(query: Query, business: InvoiceBusiness): Promise<number> {
  try {
    const rows = await query<{ next_invoice: number | string | null }>(`SELECT next_invoice FROM platform.invoice_sequences WHERE business = $1`, [business]);
    const value = Number(rows[0]?.next_invoice);
    return Number.isInteger(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}
