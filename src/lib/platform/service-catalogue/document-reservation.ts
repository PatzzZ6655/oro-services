import type { Query } from "@/lib/jobs/queries";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { claimRealInvoiceNumber } from "@/lib/platform/billing/invoice-doc";
import { claimRealQuoteNumber } from "@/lib/platform/billing/quote-number";
import { centsToDollarString } from "./money";
import { writeInvoiceWithLifecycle } from "@/lib/platform/invoices/lifecycle-write";
import {quoteValidUntil} from "@/lib/jobs-app/quote-valid";
import type {VerifiedQuoteSource} from "@/lib/platform/drive/catalogue-quote";
import { invoiceRecordDueDate } from "@/lib/platform/billing/invoice-copy";
import { writeN1Documents } from "@/lib/platform/sync/copy";
import { catalogueJobLock } from "./live-admission";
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
  await tx("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[catalogueJobLock(identity.orgId,job)]);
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
export async function registerVerifiedCatalogueDraft(query:Query,plan:CatalogueDocumentPlan,reservation:CatalogueReservation,docId:string,expectedJob?:{customer:string;address:string},quoteSource?:VerifiedQuoteSource):Promise<void>{
 if(!/^[a-zA-Z0-9_-]{10,180}$/.test(docId))throw new Error("Invalid verified document pointer.");
 const kind=plan.mode==="new_general_invoice"?"invoice":"quote";
 const s=plan.snapshot;
 await runQueryTransaction(query,async tx=>{
 await tx("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[catalogueJobLock(plan.identity.orgId,plan.identity.jobId)]);
 const stored=await tx<{id:string}>(`UPDATE platform.billing_docs SET sections=jsonb_set(
 coalesce(sections,'{}'::jsonb)||$1::jsonb,'{cataloguePricing,state}','"registered"'::jsonb,false)
 WHERE id=$2::uuid AND business=$3 AND kind=$4 AND lower(replace(job_id,'-',''))=lower(replace($5,'-',''))
 AND number=$6 AND status='draft' AND sections->'cataloguePricing'->>'state'='reserved'
 AND sections->'cataloguePricing'->>'reviewHash'=$7 AND coalesce(sections->>'docId','')=''
 AND sections->'cataloguePricing'->'snapshot'=$8::jsonb AND sections->'cataloguePricing'->'identity'=$9::jsonb
 RETURNING id::text AS id`,[JSON.stringify({docId,docUrl:"https://docs.google.com/document/d/"+docId,amountEx:centsToDollarString(s.subtotalExGstCents),gst:centsToDollarString(s.gstCents),amountInc:centsToDollarString(s.totalIncGstCents),...(kind==="invoice"?{invoiceNumber:reservation.number,invoiceType:"general"}:{quoteNumber:reservation.number})}),reservation.reservationId,plan.identity.business,kind,plan.identity.jobId,reservation.number,plan.reviewHash,JSON.stringify(plan.snapshot),JSON.stringify(plan.identity)]);
 if(stored.length!==1)throw new Error("The verified draft pointer was not registered. Review the reservation before retrying.");
 {
   // This UUID already identifies the durable reservation. Bind the native
   // invoice to it atomically, not a second independently generated identity.
   const job=await tx<{notion_id:string;business:string;customer_id:string|null;property_id:string|null;address:string|null;customer:string|null}>(`SELECT j.notion_id,j.business,j.customer_id,j.property_id,j.address,c.name AS customer FROM platform.jobs j LEFT JOIN platform.contacts c ON c.notion_id=j.customer_id
    WHERE lower(replace(j.notion_id,'-',''))=lower(replace($1,'-','')) FOR UPDATE OF j`,[plan.identity.jobId]);
   if(job.length!==1||job[0]!.business!==plan.identity.business||expectedJob&&(job[0]!.address?.trim()!==expectedJob.address.trim()||job[0]!.customer?.trim()!==expectedJob.customer.trim()))throw Error("Invoice job authority changed.");
   const dueDate=kind==="invoice"?invoiceRecordDueDate("general",plan.identity.asOf):quoteValidUntil(plan.identity.asOf);
   const updated=await tx<{id:string}>(`UPDATE platform.billing_docs SET amount_ex_gst=$2::numeric,gst=$3::numeric,total_inc_gst=$4::numeric,gdoc_id=$5,issue_date=$6::date,due_date=CASE WHEN kind='invoice' THEN $7::date ELSE NULL END,valid_until=CASE WHEN kind='quote' THEN $7::date ELSE NULL END,pricing_type=CASE WHEN kind='quote' THEN 'one' ELSE pricing_type END,customer_name=$8,property_address=$9,sections=sections||$10::jsonb WHERE id=$1::uuid AND status='draft' AND gdoc_id IS NULL AND pdf_id IS NULL RETURNING id::text AS id`,[reservation.reservationId,centsToDollarString(s.subtotalExGstCents),centsToDollarString(s.gstCents),centsToDollarString(s.totalIncGstCents),docId,plan.identity.asOf,dueDate,job[0]!.customer,job[0]!.address,JSON.stringify(kind==="invoice"?{issueDate:plan.identity.asOf,dueDate}:{issueDate:plan.identity.asOf,validUntil:dueDate,catalogueQuoteSource:quoteSource})]);
   if(updated.length!==1)throw Error("Invoice draft fields could not be registered.");
   if(kind==="quote"){
    if(!quoteSource||!/^([a-f0-9]{64})$/.test(quoteSource.sourceSha256)||!quoteSource.sourceRevision||quoteSource.sourceRevision.length>512)throw Error("Verified source quote proof required.");
    const collision=await tx(`SELECT notion_id FROM platform.quotes WHERE quote_number=$1 OR lower(replace(notion_id,'-',''))=lower(replace($2,'-',''))`,[reservation.number,reservation.reservationId]);
    const pointerCollision=await tx(`SELECT id FROM platform.documents WHERE external_id=$1 OR (parent_kind='quote' AND lower(replace(parent_id,'-',''))=lower(replace($2,'-','')))`,[docId,reservation.reservationId]);
    if(collision.length||pointerCollision.length)throw Error("Quote or source document is already registered.");
    const inserted=await tx<{notion_id:string}>(`INSERT INTO platform.quotes(notion_id,business,quote_number,job_id,property_id,customer_id,status,pricing_type,issue_date,quoted_amount_ex_gst,notion_created_at) VALUES($1,$2,$3,$4,$5,$6,'Draft','one',$7,$8::numeric,now()) RETURNING notion_id`,[reservation.reservationId,plan.identity.business,reservation.number,job[0]!.notion_id,job[0]!.property_id,job[0]!.customer_id,plan.identity.asOf,centsToDollarString(s.subtotalExGstCents)]);
    if(inserted.length!==1)throw Error("Official quote registration failed.");
    await writeN1Documents(tx,plan.identity.business,"quote",reservation.reservationId,[{id:reservation.reservationId+":quote_doc",label:"quote_doc",externalId:docId,url:"https://docs.google.com/document/d/"+docId+"/edit"}]);
    return;
   }
   const collision=await tx(`SELECT notion_id FROM platform.invoices WHERE invoice_number=$1 OR lower(replace(notion_id,'-',''))=lower(replace($2,'-',''))`,[reservation.number,reservation.reservationId]);
   const pointerCollision=await tx(`SELECT id FROM platform.documents WHERE external_id=$1 OR (parent_kind='invoice' AND lower(replace(parent_id,'-',''))=lower(replace($2,'-','')))`,[docId,reservation.reservationId]);
   if(collision.length||pointerCollision.length)throw Error("Invoice or source document is already registered.");
   const result=await writeInvoiceWithLifecycle({query:tx,notionId:reservation.reservationId,business:plan.identity.business,status:"Draft",paidDate:null,amountExGst:centsToDollarString(s.subtotalExGstCents),source:"native_sent",invoiceNumber:reservation.number,jobId:job[0]!.notion_id,propertyId:job[0]!.property_id,customerId:job[0]!.customer_id,invoiceType:"general",issueDate:plan.identity.asOf,createdAt:new Date().toISOString(),reminderSend:false});
   if(!result.ok||result.action!=="apply"||result.schema!=="lifecycle"||result.notionId!==reservation.reservationId||result.lifecycleVersion!==1)throw Error("Official draft lifecycle registration failed.");
   await writeN1Documents(tx,plan.identity.business,"invoice",reservation.reservationId,[{id:reservation.reservationId+":general_doc",label:"general_doc",externalId:docId,url:"https://docs.google.com/document/d/"+docId}]);
 }
 });
}
