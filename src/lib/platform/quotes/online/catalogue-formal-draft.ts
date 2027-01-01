import type { CatalogueDocumentPlan } from "@/lib/platform/service-catalogue/document-preflight";
import { invoiceAmountTableRows } from "@/lib/platform/service-catalogue/library";
import { centsToDollarString,gstOnCents } from "@/lib/platform/service-catalogue/money";
import type { QuoteSections } from "@/lib/jobs-app/draft-copy";
import { formalSnapshotInput,type FormalQuoteRef } from "./formal-pdf/source";

/** Reuse the established single-price formal quotation. It currently verifies
 * total GST as ten percent of total ex-GST. Mixed GST or a rounding difference
 * must use a separately reviewed formal template, never silently alter prices. */
export function catalogueFormalQuoteFields(plan:CatalogueDocumentPlan,scope:string):{pricing:"one";amount:string;optionB:"";sections:QuoteSections}{
 if(plan.mode!=="new_single_quote"||plan.identity.documentKind!=="quote"||!scope.trim())throw new Error("Confirm the quote scope and pricing first.");
 const price=plan.snapshot;
 if(price.subtotalExGstCents<=0||gstOnCents(price.subtotalExGstCents)!==price.gstCents)throw new Error("This quotation requires the exact-GST formal template. No quotation price was changed.");
 const breakdown=invoiceAmountTableRows(price).slice(0,price.lines.length).map(row=>row.description+": "+row.amount+" ex GST").join("\n");
 return {pricing:"one",amount:centsToDollarString(price.subtotalExGstCents),optionB:"",sections:{serviceOverview:scope.trim(),workItems:[{title:"Itemised pricing",desc:breakdown},{title:"",desc:""},{title:"",desc:""}],materials:"",notes:["","",`Total: $${centsToDollarString(price.totalIncGstCents)} including GST.`]}};
}

/** Apply the same source checks used for the existing PDF+online quote pair.
 * Verify the source's aggregate totals exactly against the frozen catalogue
 * snapshot before a quote can be registered or an acceptance link prepared. */
export function assertCatalogueFormalQuoteSource(plan:CatalogueDocumentPlan,ref:FormalQuoteRef,text:string,now:Date):void{
 if(plan.mode!=="new_single_quote"||ref.business!==plan.identity.business||ref.jobId!==plan.identity.jobId)throw new Error("Quotation source identity changed.");
 const source=formalSnapshotInput(ref,text,now);
 const totals=source.lineItems as {amountExGstCents:number;gstCents:number;amountIncGstCents:number}[];
 if(!Array.isArray(totals)||totals.length!==1||totals[0]!.amountExGstCents!==plan.snapshot.subtotalExGstCents||totals[0]!.gstCents!==plan.snapshot.gstCents||totals[0]!.amountIncGstCents!==plan.snapshot.totalIncGstCents)throw new Error("Formal quotation total does not match the reviewed price.");
}
