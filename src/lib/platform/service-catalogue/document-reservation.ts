import type { Query } from "@/lib/jobs/queries";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { claimRealInvoiceNumber } from "@/lib/platform/billing/invoice-doc";
import { claimRealQuoteNumber } from "@/lib/platform/billing/quote-number";
import { centsToDollarString } from "./money";
import { loadLibraryVersions } from "./library-store";
import { prepareCatalogueDocument,priorCatalogueDocuments,type CatalogueDocumentPlan } from "./document-preflight";

export type CatalogueReservation={number:string;reservationId:string};

/** Candidate reservation primitive. Caller must verify job identity before
 * invoking; the live route is not admitted yet. A single connection-bound
 * transaction serializes competing catalogue reservations and persists an exact
 * immutable price snapshot before external copy. Legacy paths need a shared
 * job reservation gate before production admission. */
export async function reserveCatalogueDraft(query:Query,plan:CatalogueDocumentPlan,externalHighest:number):Promise<CatalogueReservation>{
 if(!Number.isSafeInteger(externalHighest)||externalHighest<0)throw new Error("Unverified external document sequence.");
 const identity=plan.identity;
 const job=identity.jobId.replace(/-/g,"").toLowerCase();
 if(!/^[a-f0-9]{32}$/.test(job))throw new Error("Unverified job identity.");
 return runQueryTransaction(query,async tx=>{
  await tx("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["oro-document:"+identity.orgId+":"+job]);
  const verified=await tx<{business:string}>("SELECT business FROM platform.jobs WHERE lower(replace(notion_id,'-',''))=$1",[job]);
  if(verified.length!==1||verified[0]!.business!==identity.business)throw new Error("Work order or billing entity changed.");
  const versions=(await loadLibraryVersions(tx,identity.orgId,identity.asOf)).map(({approvedBy,approvalRef,...row})=>row);
  const reviewed=prepareCatalogueDocument({identity,selection:plan.snapshot.selection,reviewHash:plan.reviewHash,invoiceType:plan.mode==="new_general_invoice"?"general":undefined,quotePricing:plan.mode==="new_single_quote"?"one":undefined},versions,await priorCatalogueDocuments(tx,identity.jobId));
  if(reviewed.mode!==plan.mode)throw new Error("Document kind changed.");
  // Acquire the existing sequence lock in a separate statement so a waiting transaction reads a fresh maximum.
  await tx("SELECT pg_advisory_xact_lock(hashtext($1))",[(plan.mode==="new_general_invoice"?"invoice-live:":"quote-live:")+identity.business]);
  const number=plan.mode==="new_general_invoice"?await claimRealInvoiceNumber({query:tx,business:identity.business,jobId:identity.jobId,invoiceType:"general",externalHighest}):
   await claimRealQuoteNumber({query:tx,business:identity.business,jobId:identity.jobId,externalHighest});
  if(!number)throw new Error("Document number was not reserved.");
  const kind=plan.mode==="new_general_invoice"?"invoice":"quote";
  const stored=await tx<{id:string}>(`UPDATE platform.billing_docs SET sections=coalesce(sections,'{}'::jsonb)||$1::jsonb
 WHERE business=$2 AND kind=$3 AND lower(replace(job_id,'-',''))=$4 AND number=$5 AND status='draft'
   AND NOT (coalesce(sections,'{}'::jsonb)?'cataloguePricing')
 RETURNING id::text AS id`,[JSON.stringify({cataloguePricing:{state:"reserved",reviewHash:reviewed.reviewHash,snapshot:reviewed.snapshot,identity:reviewed.identity}}),identity.business,kind,job,number]);
  if(stored.length!==1||!stored[0]!.id)throw new Error("The price snapshot was not reserved.");
  return {number,reservationId:stored[0]!.id};
 });
}

/** Writes only the verified new draft pointer and reviewed figures. No send,
 * job-status transition, acceptance or payment. Retry is not a new copy. */
export async function registerVerifiedCatalogueDraft(query:Query,plan:CatalogueDocumentPlan,reservation:CatalogueReservation,docId:string):Promise<void>{
 if(!/^[a-zA-Z0-9_-]{10,180}$/.test(docId))throw new Error("Invalid verified document pointer.");
 const kind=plan.mode==="new_general_invoice"?"invoice":"quote";
 const s=plan.snapshot;
 const stored=await query<{id:string}>(`UPDATE platform.billing_docs SET sections=jsonb_set(
 coalesce(sections,'{}'::jsonb)||$1::jsonb,'{cataloguePricing,state}','"registered"'::jsonb,false)
 WHERE id=$2::uuid AND business=$3 AND kind=$4 AND lower(replace(job_id,'-',''))=lower(replace($5,'-',''))
 AND number=$6 AND status='draft' AND sections->'cataloguePricing'->>'state'='reserved'
 AND sections->'cataloguePricing'->>'reviewHash'=$7 AND coalesce(sections->>'docId','')=''
 AND sections->'cataloguePricing'->'snapshot'=$8::jsonb AND sections->'cataloguePricing'->'identity'=$9::jsonb
 RETURNING id::text AS id`,[JSON.stringify({docId,docUrl:"https://docs.google.com/document/d/"+docId,amountEx:centsToDollarString(s.subtotalExGstCents),gst:centsToDollarString(s.gstCents),amountInc:centsToDollarString(s.totalIncGstCents),...(kind==="invoice"?{invoiceNumber:reservation.number,invoiceType:"general"}:{quoteNumber:reservation.number})}),reservation.reservationId,plan.identity.business,kind,plan.identity.jobId,reservation.number,plan.reviewHash,JSON.stringify(plan.snapshot),JSON.stringify(plan.identity)]);
 if(stored.length!==1)throw new Error("The verified draft pointer was not registered. Review the reservation before retrying.");
}
