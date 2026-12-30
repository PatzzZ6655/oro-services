import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";

/** In Neon-only mode retain every historical number, including void/archived
 * records. They remain reserved. Native billing drafts and Flourish quotes
 * also participate in the floor, without consulting retired Notion. */
export async function ownedDocumentNumbers(query: Query,business:Business,kind:"quote"|"invoice"):Promise<string[]>{
  const table=kind==="quote"?"quotes":"invoices";
  const column=kind==="quote"?"quote_number":"invoice_number";
  const rows=await query<{number:string|null}>(
    `SELECT ${column} AS number FROM platform.${table} WHERE business=$1
     UNION ALL SELECT coalesce(nullif(number,''),nullif(sections->>$3,''),note) FROM platform.billing_docs WHERE business=$1 AND kind=$2
     ${kind==="quote"?"UNION ALL SELECT quote_number FROM platform.flourish_quotes WHERE business=$1":""}`,
    [business,kind,kind==="quote"?"quoteNumber":"invoiceNumber"]);
  return [...new Set(rows.map(row=>(row.number??"").trim()).filter(Boolean))];
}
