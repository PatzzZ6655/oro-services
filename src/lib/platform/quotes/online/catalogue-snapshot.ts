import { invoiceAmountTableRows } from "@/lib/platform/service-catalogue/library";
import type { CatalogueDocumentPlan } from "@/lib/platform/service-catalogue/document-preflight";
import { buildQuoteSnapshot,parseFrozenQuoteSnapshot } from "./snapshot";
import type { QuoteSnapshot } from "./types";

/** Prepare the same customer-facing quote snapshot format used by the
 * existing formal online flow. Never forwards internal cost/reason/version
 * metadata; those remain in the separately reserved billing draft.
 * Its actual formal PDF source must be verified before publication. */
export function buildCatalogueQuoteSnapshot(input:{
 plan:CatalogueDocumentPlan;quoteNumber:string;customerName:string;address:string;
 recipientName:string;recipientEmail:string;scopeItems:readonly string[];expiresAt:string;
}):QuoteSnapshot{
 const {plan}=input;
 if(plan.mode!=="new_single_quote"||plan.identity.documentKind!=="quote")throw new Error("Expected a new single-price quote.");
 const prefix=plan.identity.business==="emoro"?"EMB_Q_":"EMP_Q_";
 if(!new RegExp("^"+prefix+"\\d+$").test(input.quoteNumber)||!input.customerName.trim()||!input.address.trim()||!input.recipientEmail.trim()||!input.scopeItems.some(s=>s.trim()))throw new Error("The quotation identity or scope is incomplete.");
 const descriptions=invoiceAmountTableRows(plan.snapshot).slice(0,plan.snapshot.lines.length);
 const lines=plan.snapshot.lines.map((line,i)=>{
   const label=descriptions[i]?.description;
   if(!label||label.length>240)throw new Error("Shorten the customer-facing quotation line.");
   return {label,amountExGstCents:line.amountExGstCents,gstCents:line.gstCents,amountIncGstCents:line.amountIncGstCents};
 });
 const snapshot=buildQuoteSnapshot({business:plan.identity.business,quoteNumber:input.quoteNumber,customerName:input.customerName,address:input.address,recipientEmail:input.recipientEmail,recipientName:input.recipientName,scopeItems:input.scopeItems,lineItems:lines,expiresAt:input.expiresAt});
 if(snapshot.subtotalExGstCents!==plan.snapshot.subtotalExGstCents||snapshot.gstCents!==plan.snapshot.gstCents||snapshot.totalIncGstCents!==plan.snapshot.totalIncGstCents||!parseFrozenQuoteSnapshot(snapshot))throw new Error("Quotation snapshot differs from the reviewed calculation.");
 return snapshot;
}
