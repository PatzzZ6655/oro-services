import {readStoredCatalogueDraft} from "@/lib/platform/service-catalogue/stored-document";
import {catalogueDocumentsLiveOn} from "@/lib/platform/service-catalogue/live-admission";
import type {Business} from "@/lib/jobs-app/types";
import {dollarsToCents} from "@/lib/platform/service-catalogue/money";
import type {Query} from "@/lib/jobs/queries";
import type {FormalQuoteRef} from "./source";
/** Existing ORO formal quote record is authoritative; no new quote number, Notion fallback,
 * browser-supplied unbound Drive file, or unrelated job allowed. */
export async function formalReferenceExists(query:Query,ref:FormalQuoteRef,locked=false):Promise<boolean>{
 if(!ref.jobId||!ref.quoteId||!ref.docId)return false;
 if(locked){
   const existing=await query<{status:string}>(`SELECT status FROM platform.quote_links WHERE org_id='oro' AND business=$1 AND quote_id=$2 FOR UPDATE`,[ref.business,ref.quoteId]);
   if(existing.some(row=>["draft","published","accepted"].includes(row.status)))return false;
 }
 const rows=await query<{external_id:string;quoted_amount_ex_gst:string|null}>(`SELECT d.external_id,q.quoted_amount_ex_gst FROM platform.quotes q
  JOIN platform.jobs j ON j.notion_id=q.job_id AND j.business=q.business
  JOIN platform.documents d ON d.business=q.business AND d.parent_kind='quote' AND replace(d.parent_id,'-','')=replace(q.notion_id,'-','')
  WHERE q.business=$1 AND replace(coalesce(q.job_id,''),'-','')=replace($2,'-','') AND q.quote_number=$3
  AND d.label='quote_doc' AND q.option_a_min IS NULL AND q.option_a_max IS NULL AND q.option_b_min IS NULL AND q.option_b_max IS NULL AND q.status=ANY(ARRAY['Draft','Quote Pending Approve'])
  `+(locked?"FOR UPDATE OF q FOR SHARE OF d,j":""),[ref.business,ref.jobId,ref.quoteId]);
 if(rows.length!==1||rows[0]?.external_id!==ref.docId)return false;
 if(ref.expectedExCents!==undefined){try{if(rows[0].quoted_amount_ex_gst===null||dollarsToCents(String(rows[0].quoted_amount_ex_gst))!==ref.expectedExCents)return false}catch{return false}}
 const catalogue=await readStoredCatalogueDraft(query,{business:ref.business,jobId:ref.jobId,number:ref.quoteId,docId:ref.docId,kind:"quote"});
 if(catalogue){
   if(!catalogueDocumentsLiveOn()||!catalogue.quoteSource)return false;
   if(locked&&(ref.sourceSha256!==catalogue.quoteSource.sourceSha256||ref.sourceRevision!==catalogue.quoteSource.sourceRevision||ref.expectedExCents!==catalogue.snapshot.subtotalExGstCents))return false;
   const recipients=await query<{email:string|null}>(`SELECT c.email FROM platform.jobs j JOIN platform.contacts c ON c.notion_id=j.customer_id WHERE j.business=$1 AND lower(replace(j.notion_id,'-',''))=lower(replace($2,'-',''))`,[ref.business,ref.jobId]);
   if(recipients.length!==1||recipients[0]?.email?.trim().toLowerCase()!==ref.recipientEmail.trim().toLowerCase())return false;
 }
 if(locked){
   const links=await query<{status:string}>(`SELECT status FROM platform.quote_links WHERE org_id='oro' AND business=$1 AND quote_id=$2`,[ref.business,ref.quoteId]);
   if(links.some(row=>["draft","published","accepted"].includes(row.status)))return false;
 }
 return true;
}

export async function formalSourceOpen(query:Query,business:Business,jobId:string,quoteId:string,expectedExCents:number):Promise<boolean>{
 const rows=await query<{status:string;quoted_amount_ex_gst:string|null}>(`SELECT q.status,q.quoted_amount_ex_gst FROM platform.quotes q JOIN platform.jobs j ON j.notion_id=q.job_id AND j.business=q.business
 WHERE q.business=$1 AND replace(q.job_id,'-','')=replace($2,'-','') AND q.quote_number=$3 FOR SHARE OF q`,[business,jobId,quoteId]);
 try{return rows.length===1&&["Draft","Quote Pending Approve"].includes(rows[0]!.status)&&rows[0]!.quoted_amount_ex_gst!==null&&dollarsToCents(String(rows[0]!.quoted_amount_ex_gst))===expectedExCents}catch{return false}
}
