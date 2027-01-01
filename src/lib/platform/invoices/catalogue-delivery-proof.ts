import {createHash} from "node:crypto";
import type {Query} from "@/lib/jobs/queries";
import type {Business} from "@/lib/jobs-app/types";
import {readStoredCatalogueDraft,catalogueInvoiceFigures} from "@/lib/platform/service-catalogue/stored-document";
import {catalogueDocumentsLiveOn,catalogueJobLock} from "@/lib/platform/service-catalogue/live-admission";
import {extractA9DocsText} from "./a9-document-content";
import {runQueryTransaction} from "./query-transaction";
import {writeInvoiceWithLifecycle} from "./lifecycle-write";
import {markInvoiceSent} from "@/lib/platform/billing/invoice-doc";
import {centsToDollarString} from "@/lib/platform/service-catalogue/money";
const hash=(input:Uint8Array|string)=>createHash("sha256").update(input).digest("hex");
export const catalogueDeliveryEnabled=(env:object=process.env)=>catalogueDocumentsLiveOn(env)&&(env as {PLATFORM_SERVICE_PRICE_LIBRARY_DELIVERY?:string}).PLATFORM_SERVICE_PRICE_LIBRARY_DELIVERY==="1";
type Identity={business:Business;jobId:string;number:string};
export type CatalogueReceiptProof={invoiceId:string;docId:string;pdfId:string;reviewHash:string;sourceSha256:string;sourceRevision:string;pdfSha256:string;amountEx:string;amountInc:string;gst:string};

/** Exact registered authority, current official pointers and immutable retained
 * review proof. No amount is recomputed from today's rate or browser data. */
export async function readCatalogueReceiptProof(query:Query,input:Identity):Promise<CatalogueReceiptProof|null>{
 const draft=await readStoredCatalogueDraft(query,{...input,kind:"invoice"});
 if(!draft)return null;
 const rows=await query<{id:string;sections:Record<string,unknown>}>(`SELECT b.id::text AS id,b.sections FROM platform.billing_docs b JOIN platform.invoices i ON i.notion_id=b.id::text JOIN platform.invoice_lifecycle_review r ON r.notion_id=i.notion_id
  WHERE b.business=$1 AND b.number=$2 AND lower(replace(b.job_id,'-',''))=lower(replace($3,'-','')) AND b.kind='invoice' AND b.status='draft' AND i.business=b.business AND i.invoice_number=b.number AND lower(replace(i.job_id,'-',''))=lower(replace($3,'-',''))
  AND i.status='Draft' AND i.document_status='draft' AND i.delivery_status='not_sent' AND i.payment_status='unpaid' AND coalesce(i.paid_date,'')='' AND i.voided_at IS NULL AND coalesce(i.superseded_by_invoice_id,'')='' AND coalesce(i.credit_note_ref,'')='' AND r.review_state='auto_mapped' AND r.lifecycle_version=1
  AND i.amount_ex_gst=b.amount_ex_gst AND b.amount_ex_gst=$4::numeric AND b.gst=$5::numeric AND b.total_inc_gst=$6::numeric AND b.gdoc_id=b.sections->>'docId' AND b.pdf_id=b.sections->>'pdfId'
  AND NOT EXISTS(SELECT 1 FROM platform.billing_events e WHERE e.doc_id=b.id AND e.action='sent')`,[input.business,input.number,input.jobId,centsToDollarString(draft.snapshot.subtotalExGstCents),centsToDollarString(draft.snapshot.gstCents),centsToDollarString(draft.snapshot.totalIncGstCents)]);
 if(rows.length!==1)throw Error("Official reviewed invoice no longer eligible.");
 const {id,sections}=rows[0]!,p=sections.cataloguePdfProof as Record<string,unknown>|undefined,a=sections.cataloguePdfAttempt as Record<string,unknown>|undefined;
 if(!p||!a||a.state!=="registered"||p.docId!==draft.docId||p.pdfId!==sections.pdfId||p.reviewHash!==draft.reviewHash||!['sourceSha256','pdfSha256','reviewHash'].every(k=>typeof p[k]==="string"&&/^[a-f0-9]{64}$/.test(String(p[k])))||typeof p.sourceRevision!=="string"||!p.sourceRevision||typeof p.pdfId!=="string"||!/^[-_a-zA-Z0-9]{10,150}$/.test(p.pdfId)||!["docId","reviewHash","sourceSha256","sourceRevision","pdfSha256"].every(k=>a[k]===p[k]))throw Error("Retained PDF proof incomplete.");
 const pointers=await query<{label:string;external_id:string;url:string;business:string}>(`SELECT label,external_id,url,business FROM platform.documents WHERE parent_kind='invoice' AND lower(replace(parent_id,'-',''))=lower(replace($1,'-',''))`,[id]);
 if(pointers.length!==2||!pointers.some(x=>x.business===input.business&&x.label==="general_doc"&&x.external_id===draft.docId&&x.url==="https://docs.google.com/document/d/"+draft.docId)||!pointers.some(x=>x.business===input.business&&x.label==="final_pdf"&&x.external_id===p.pdfId&&x.url===p.pdfUrl))throw Error("Official retained PDF pointers changed.");
 return {invoiceId:id,docId:draft.docId,pdfId:p.pdfId,reviewHash:draft.reviewHash,sourceSha256:String(p.sourceSha256),sourceRevision:p.sourceRevision,pdfSha256:String(p.pdfSha256),amountEx:centsToDollarString(draft.snapshot.subtotalExGstCents),gst:centsToDollarString(draft.snapshot.gstCents),amountInc:centsToDollarString(draft.snapshot.totalIncGstCents)};
}
export async function verifyCatalogueReceiptBytes(query:Query,input:Identity,proof:CatalogueReceiptProof,bytes:Uint8Array,doc:unknown):Promise<void>{
 const draft=await readStoredCatalogueDraft(query,{...input,docId:proof.docId,kind:"invoice"});
 if(!draft||draft.reviewHash!==proof.reviewHash||(doc as {documentId?:unknown}).documentId!==proof.docId||(doc as {revisionId?:unknown}).revisionId!==proof.sourceRevision||hash(extractA9DocsText(doc))!==proof.sourceSha256||hash(bytes)!==proof.pdfSha256)throw Error("Reviewed source or retained PDF bytes changed.");
 catalogueInvoiceFigures(draft,doc);
}

/** Commit the actual provider receipt, billing event and existing native
 * lifecycle together; no Notion or second invoice. Called only after SMTP
 * accepted the reviewed pair. Failures stay in the existing family barrier. */
export async function persistCatalogueReceipt(query:Query,input:Identity,expected:CatalogueReceiptProof,receipt:{messageId:string;subject:string;reportAttachmentReview:{reviewHash:string;storeKey:string;reportNumber:string;taxSha256:string;reportSha256:string;reportFilename:string}}):Promise<void>{
 if(!receipt.messageId.trim()||receipt.reportAttachmentReview.taxSha256!==expected.pdfSha256)throw Error("Accepted exact attachment receipt required.");
 await runQueryTransaction(query,async tx=>{
  await tx("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[catalogueJobLock("oro",input.jobId)]);
  const current=await readCatalogueReceiptProof(tx,input);
  if(!current||JSON.stringify(current)!==JSON.stringify(expected))throw Error("Reviewed invoice changed before receipt registration.");
  const result=await writeInvoiceWithLifecycle({query:tx,notionId:current.invoiceId,business:input.business,status:"Sent",source:"native_sent",paidDate:null,expectedVersion:1,mode:"status_only",invoiceNumber:input.number,reminderSend:false});
  if(!result.ok||result.action!=="apply"||result.lifecycleVersion!==2)throw Error("Native lifecycle receipt failed.");
  await markInvoiceSent({query:tx,id:current.invoiceId,number:input.number,messageId:receipt.messageId,subject:receipt.subject,reportAttachmentReview:receipt.reportAttachmentReview});
 });
}
