import {createHash} from "node:crypto";
import type {Query} from "@/lib/jobs/queries";
import { runQueryTransaction } from "./query-transaction";
import { catalogueJobLock } from "@/lib/platform/service-catalogue/live-admission";
import type {Business} from "@/lib/jobs-app/types";
import {recentInvoiceFolder,quotePdfFileName,sameNamePdfQuery} from "@/lib/platform/drive/quote-pdf";
import {prepareCatalogueInvoicePdfProof} from "./catalogue-pdf-proof";

export type ExportProof=Awaited<ReturnType<typeof prepareCatalogueInvoicePdfProof>>;
export type RetainedProof=Omit<ExportProof,"bytes">&{pdfId:string;pdfUrl:string;fileName:string};
const idValid=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{10,180}$/.test(v);
const hash=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");

/** Retain the *same* independently verified bytes, never re-export or trash.
 * A duplicate or unknown outcome requires review; identical bytes may be
 * recovered only with an exact folder/name and hash. Caller must serialize
 * this operation per registered draft before allowing a real invocation. */
export async function retainCatalogueInvoicePdf(input:{token:string;business:Business;title:string;number:string;proof:ExportProof;fetchImpl?:typeof fetch}):Promise<RetainedProof>{
 const {proof}=input;
 if(!idValid(proof.docId)||!proof.sourceRevision||![proof.reviewHash,proof.sourceSha256,proof.pdfSha256].every(x=>/^[a-f0-9]{64}$/.test(x))||hash(proof.bytes)!==proof.pdfSha256)throw Error("The verified PDF bytes changed.");
 const fileName=quotePdfFileName(input.title);
 if(!fileName.startsWith(input.number+" ")&&!fileName.startsWith(input.number+"_")&&fileName!==input.number+".pdf")throw Error("Invoice PDF filename does not identify its invoice.");
 const folderId=recentInvoiceFolder[input.business],fetchImpl=input.fetchImpl??fetch;
 const headers={authorization:`Bearer ${input.token}`};
 const params=new URLSearchParams({q:sameNamePdfQuery(fileName,folderId),fields:"nextPageToken,files(id,name,mimeType,parents,trashed)",spaces:"drive",supportsAllDrives:"true",includeItemsFromAllDrives:"true",pageSize:"100"});
 const response=await fetchImpl(`https://www.googleapis.com/drive/v3/files?${params}`,{headers,signal:AbortSignal.timeout(20000)});
 if(!response.ok)throw Error("The PDF folder could not be verified.");
 const listed=await response.json() as {nextPageToken?:unknown;files?:{id?:unknown;name?:unknown;mimeType?:unknown;parents?:unknown;trashed?:unknown}[]};
 if(listed.nextPageToken||!Array.isArray(listed.files)||listed.files.length>1)throw Error("Existing PDF identity is ambiguous. No PDF was replaced.");
 let pdfId:unknown=listed.files[0]?.id;
 if(listed.files.length){
   const file=listed.files[0]!;
   if(!idValid(pdfId)||file.name!==fileName||file.mimeType!=="application/pdf"||file.trashed!==false||!Array.isArray(file.parents)||file.parents.length!==1||file.parents[0]!==folderId)throw Error("Existing PDF identity does not match.");
 }else{
   const boundary="oropdf-"+crypto.randomUUID();
   const metadata=JSON.stringify({name:fileName,mimeType:"application/pdf",parents:[folderId]});
   const lead=new TextEncoder().encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`),tail=new TextEncoder().encode(`\r\n--${boundary}--`);
   const body=new Uint8Array(lead.length+proof.bytes.length+tail.length);body.set(lead);body.set(proof.bytes,lead.length);body.set(tail,lead.length+proof.bytes.length);
   const uploaded=await fetchImpl("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,parents,trashed",{method:"POST",headers:{...headers,"content-type":`multipart/related; boundary=${boundary}`},body,signal:AbortSignal.timeout(30000)});
   if(!uploaded.ok)throw Error("PDF retention outcome requires review; do not upload again automatically.");
   const saved=await uploaded.json() as {id?:unknown;name?:unknown;mimeType?:unknown;parents?:unknown;trashed?:unknown};pdfId=saved.id;
   if(!idValid(pdfId)||saved.name!==fileName||saved.mimeType!=="application/pdf"||saved.trashed!==false||!Array.isArray(saved.parents)||saved.parents.length!==1||saved.parents[0]!==folderId)throw Error("Saved PDF identity not verified. Review the retained file before retrying.");
 }
 if(!idValid(pdfId)||pdfId===proof.docId)throw Error("PDF ID was not verified.");
 const download=await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(pdfId)}?alt=media&supportsAllDrives=true`,{headers,signal:AbortSignal.timeout(30000)});
 if(!download.ok)throw Error("Retained PDF readback unavailable.");
 const bytes=new Uint8Array(await download.arrayBuffer());
 if(bytes.length!==proof.bytes.length||hash(bytes)!==proof.pdfSha256)throw Error("Retained PDF does not match the reviewed export. Nothing was replaced.");
 const {bytes:_,...metadata}=proof;
 return {...metadata,pdfId,pdfUrl:`https://drive.google.com/file/d/${pdfId}/view`,fileName};
}

/** Claim a single durable retention attempt *before* provider upload. An
 * uncertain outcome deliberately holds the draft for review; no auto retry. */
export async function claimCatalogueInvoicePdfRetention(query:Query,input:{business:Business;jobId:string;number:string;proof:ExportProof}):Promise<string>{
 const p=input.proof,job=input.jobId.replace(/-/g,"").toLowerCase();
 if(!/^[a-f0-9]{32}$/.test(job)||!idValid(p.docId)||!p.sourceRevision||![p.reviewHash,p.sourceSha256,p.pdfSha256].every(x=>/^[a-f0-9]{64}$/.test(x))||hash(p.bytes)!==p.pdfSha256)throw Error("Invalid verified PDF reservation.");
 const claimId=crypto.randomUUID();
 return runQueryTransaction(query,async tx=>{
   await tx("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[catalogueJobLock("oro",job)]);
   const result=await tx<{id:string}>(`UPDATE platform.billing_docs SET sections=coalesce(sections,'{}'::jsonb)||$1::jsonb
    WHERE business=$2 AND kind='invoice' AND number=$3 AND lower(replace(job_id,'-',''))=$4 AND status='draft'
    AND id=(SELECT id FROM platform.billing_docs WHERE business=$2 AND kind='invoice' AND number=$3)
    AND sections->>'docId'=$5 AND sections->'cataloguePricing'->>'state'='registered' AND sections->'cataloguePricing'->>'reviewHash'=$6
    AND coalesce(sections->>'pdfId','')='' AND coalesce(sections->>'pdfUrl','')='' AND NOT (sections?'cataloguePdfProof') AND NOT (sections?'cataloguePdfAttempt') RETURNING id::text AS id`,[JSON.stringify({cataloguePdfAttempt:{claimId,state:"reserved",reviewHash:p.reviewHash,docId:p.docId,sourceRevision:p.sourceRevision,sourceSha256:p.sourceSha256,pdfSha256:p.pdfSha256}}),input.business,input.number,job,p.docId,p.reviewHash]);
   if(result.length!==1)throw Error("PDF retention already attempted or exact draft not verified. Review before retrying.");
   return claimId;
 });
}

/** Persist the verified artifact with one exact draft compare-and-set.
 * No change to amounts, status, job, source document or prior PDF pointer. */
export async function registerCatalogueInvoicePdf(query:Query,input:{business:Business;jobId:string;number:string;proof:RetainedProof;claimId:string}):Promise<void>{
 const p=input.proof;
 if(!/^[a-f0-9-]{36}$/.test(input.claimId)||!idValid(p.docId)||!idValid(p.pdfId)||p.docId===p.pdfId||p.pdfUrl!==`https://drive.google.com/file/d/${p.pdfId}/view`||!p.sourceRevision||![p.reviewHash,p.sourceSha256,p.pdfSha256].every(x=>/^[a-f0-9]{64}$/.test(x)))throw Error("Invalid retained proof.");
 const rows=await query<{id:string}>(`UPDATE platform.billing_docs SET sections=jsonb_set(coalesce(sections,'{}'::jsonb)||$1::jsonb,'{cataloguePdfAttempt,state}','\"registered\"'::jsonb,false)
 WHERE business=$2 AND kind='invoice' AND number=$3 AND lower(replace(job_id,'-',''))=lower(replace($4,'-','')) AND status='draft'
 AND id=(SELECT id FROM platform.billing_docs WHERE business=$2 AND kind='invoice' AND number=$3)
 AND sections->>'docId'=$5 AND sections->'cataloguePricing'->>'state'='registered' AND sections->'cataloguePricing'->>'reviewHash'=$6
 AND coalesce(sections->>'pdfId','')='' AND coalesce(sections->>'pdfUrl','')='' AND NOT (sections?'cataloguePdfProof')
 AND sections->'cataloguePdfAttempt'->>'state'='reserved' AND sections->'cataloguePdfAttempt'->>'claimId'=$7
 AND sections->'cataloguePdfAttempt'->>'reviewHash'=$6 AND sections->'cataloguePdfAttempt'->>'docId'=$5
 AND sections->'cataloguePdfAttempt'->>'sourceRevision'=$8 AND sections->'cataloguePdfAttempt'->>'sourceSha256'=$9 AND sections->'cataloguePdfAttempt'->>'pdfSha256'=$10 RETURNING id::text AS id`,[JSON.stringify({pdfId:p.pdfId,pdfUrl:p.pdfUrl,cataloguePdfProof:p}),input.business,input.number,input.jobId,p.docId,p.reviewHash,input.claimId,p.sourceRevision,p.sourceSha256,p.pdfSha256]);
 if(rows.length!==1)throw Error("PDF proof was not registered against the exact draft. Review before retrying.");
}

type OfficialPdfIdentity={business:Business;jobId:string;number:string;proof:Pick<ExportProof,"docId">};
async function lockOfficialDraft(tx:Query,input:OfficialPdfIdentity){
  await tx("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[catalogueJobLock("oro",input.jobId)]);
  const rows=await tx<{id:string;notion_id:string}>(`SELECT b.id::text AS id,i.notion_id FROM platform.billing_docs b JOIN platform.invoices i ON i.notion_id=b.id::text JOIN platform.invoice_lifecycle_review r ON r.notion_id=i.notion_id
   WHERE b.business=$1 AND b.number=$2 AND b.kind='invoice' AND b.status='draft' AND i.business=b.business AND i.invoice_number=b.number
   AND lower(replace(b.job_id,'-',''))=lower(replace($3,'-','')) AND lower(replace(i.job_id,'-',''))=lower(replace($3,'-',''))
   AND i.status='Draft' AND i.document_status='draft' AND i.delivery_status='not_sent' AND i.payment_status='unpaid' AND coalesce(i.paid_date,'')=''
   AND i.voided_at IS NULL AND coalesce(i.superseded_by_invoice_id,'')='' AND coalesce(i.credit_note_ref,'')=''
   AND r.review_state='auto_mapped' AND r.lifecycle_version=1
   AND i.amount_ex_gst=CAST(b.sections->>'amountEx' AS numeric) AND b.amount_ex_gst=i.amount_ex_gst AND b.gdoc_id=$4 AND b.pdf_id IS NULL
   FOR UPDATE OF b,i,r`,[input.business,input.number,input.jobId,input.proof.docId]);
  if(rows.length!==1)throw Error("Official draft identity or lifecycle changed.");
  const pointers=await tx<{business:string;label:string;external_id:string;url:string}>(`SELECT business,label,external_id,url FROM platform.documents
   WHERE parent_kind='invoice' AND lower(replace(parent_id,'-',''))=lower(replace($1,'-','')) FOR UPDATE`,[rows[0]!.notion_id]);
  const docUrl="https://docs.google.com/document/d/"+input.proof.docId;
  if(pointers.length!==1||pointers[0]!.business!==input.business||pointers[0]!.label!=="general_doc"||pointers[0]!.external_id!==input.proof.docId||pointers[0]!.url!==docUrl)throw Error("Official source document pointer changed.");
  return {id:rows[0]!.notion_id,docUrl};
}

/** No provider upload until the real draft and source pointer are verified. */
export async function claimOfficialCatalogueInvoicePdf(query:Query,input:{business:Business;jobId:string;number:string;proof:ExportProof}):Promise<string>{
 return runQueryTransaction(query,async tx=>{
  await lockOfficialDraft(tx,input);
  return claimCatalogueInvoicePdfRetention(tx,input);
 });
}

/** Bind the retained bytes to the already registered native invoice and
 * billing reservation together. No second invoice or delivery event. */
export async function registerOfficialCatalogueInvoicePdf(query:Query,input:{business:Business;jobId:string;number:string;proof:RetainedProof;claimId:string}):Promise<void>{
 const {writeN1Documents}=await import("@/lib/platform/sync/copy");
 await runQueryTransaction(query,async tx=>{
  const {id,docUrl}=await lockOfficialDraft(tx,input);
  if((await tx("SELECT id FROM platform.documents WHERE external_id=$1",[input.proof.pdfId])).length)throw Error("PDF is already registered to another document.");
  await registerCatalogueInvoicePdf(tx,input);
  const saved=await tx<{id:string}>(`UPDATE platform.billing_docs SET pdf_id=$2 WHERE id=$1::uuid AND status='draft' AND gdoc_id=$3 AND pdf_id IS NULL RETURNING id::text AS id`,[id,input.proof.pdfId,input.proof.docId]);
  if(saved.length!==1)throw Error("Native PDF pointer changed.");
  await writeN1Documents(tx,input.business,"invoice",id,[
    {id:id+":general_doc",label:"general_doc",externalId:input.proof.docId,url:docUrl},
    {id:id+":final_pdf",label:"final_pdf",externalId:input.proof.pdfId,url:input.proof.pdfUrl},
  ]);
 });
}
