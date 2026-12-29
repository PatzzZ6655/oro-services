import {planFormalPairMail,renderFormalPairEml} from "./mail-plan";
import {QUOTE_PUBLIC_DECISION_ENABLED} from "../decision-mode";
import {isBusiness} from "@/lib/jobs-app/types";
import {openA11PersistentQuery,A11_ORG_ID} from "@/lib/platform/persistent-links/runtime";
import {quoteDriveToken} from "@/lib/platform/billing/quote-pdf";
import {createSqlOnlineQuoteStore} from "@/lib/platform/quotes/online/sql-store";
import {onlineQuoteStore} from "@/lib/platform/quotes/online/runtime";
import {quotePublicJson} from "@/lib/platform/quotes/online/handle";
import {allowQuotePublicHit} from "@/lib/platform/quotes/online/rate";
import {clientAddress} from "@/lib/rate-limit";
import {formalPdfEnabled,formalPdfSchemaReady} from "./schema";
import {prepareFormalSource,type FormalQuoteRef} from "./source";
import {formalReferenceExists} from "./reference";
import {formalPdfResponse,publicFormalPdf,publishFormalPair,staffFormalPdf} from "./service";

const unavailable=()=>quotePublicJson({ok:false,message:"This quotation PDF is not available."},404);
const transient=()=>quotePublicJson({ok:false,message:"Quotation PDF storage unavailable. Nothing was sent."},503);
export function parseFormalRef(body:unknown):FormalQuoteRef|null{
 if(!body||typeof body!=="object")return null;
 const b=body as Record<string,unknown>;
 if(!isBusiness(b.business)||!["jobId","quoteId","docId","recipientEmail"].every(k=>typeof b[k]==="string"))return null;
 const jobId=String(b.jobId).trim(),quoteId=String(b.quoteId).trim(),docId=String(b.docId).trim(),recipientEmail=String(b.recipientEmail).trim().toLowerCase();
 const prefix=b.business==="emoro"?"EMB_Q_":"EMP_Q_";
 if(!/^[a-zA-Z0-9_-]{1,100}$/.test(jobId)||!new RegExp("^"+prefix+"[0-9]{4,}$").test(quoteId)||! /^[A-Za-z0-9_-]{10,150}$/.test(docId)||recipientEmail.length>254||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail))return null;
 return {business:b.business,jobId,quoteId,docId,recipientEmail};
}
export async function handlePrepareFormalPair(request:Request):Promise<Response>{
 if(!formalPdfEnabled())return unavailable();
 const ref=parseFormalRef(await request.json().catch(()=>null));if(!ref)return quotePublicJson({ok:false,message:"Choose an existing formal quotation and verify the recipient email."},400);
 try{
   const query=await openA11PersistentQuery();
   if(!await formalPdfSchemaReady(query))return transient();
   if(!await formalReferenceExists(query,ref))return quotePublicJson({ok:false,message:"The selected formal quotation is not registered on this job. Nothing was sent."},409);
   const token=await quoteDriveToken();
   const source=await prepareFormalSource(ref,token);
   const pair=await publishFormalPair(source,createSqlOnlineQuoteStore(query,{orgId:A11_ORG_ID,requireTransaction:true,formalPdf:true}));
   if(!pair.ok)return quotePublicJson({ok:false,message:pair.message},pair.status);
   const link=pair.value.link;
   // publishFormalPair has already verified these exact bytes in its transaction.
   const mail=planFormalPairMail(link,{quoteLinkId:link.id,orgId:link.orgId,business:link.business,legalEntityId:link.legalEntityId,snapshotHash:link.snapshotHash,pdfSha256:source.pdfSha256,sourceSha256:source.sourceSha256,sourceDocId:source.docId,sourceRevision:source.revision,bytes:source.bytes},pair.value.token);
   // Existing formal PDF + link; no calling a provider or claiming it was sent.
   return quotePublicJson({ok:true,quoteLinkId:link.id,quoteNumber:link.quoteId,pdfSha256:source.pdfSha256,onlineUrl:mail.onlineUrl,
      pdfPath:"/jobs/api/quotes/online/formal/pdf?id="+encodeURIComponent(link.id),
      recipientEmail:ref.recipientEmail,emailText:mail.text,emailHtml:mail.html,subject:mail.subject,sent:false,publicDecisionEnabled:QUOTE_PUBLIC_DECISION_ENABLED,
      message:"Original formal PDF frozen and online link prepared. Reply by email for approval; nothing was emailed."});
 }catch(e){
   if((e as {code?:string})?.code==="23505")return quotePublicJson({ok:false,message:"A matching quotation link already exists. Do not recreate or resend."},409);
   return quotePublicJson({ok:false,message:"The original formal PDF could not be verified. No quotation was sent. Use the existing formal PDF workflow for unsupported quotes."},409);
 }
}
export async function handlePublicFormalPdf(request:Request,token:string):Promise<Response>{
 if(!formalPdfEnabled())return unavailable();
 if(!allowQuotePublicHit("pdf:"+clientAddress(request.headers)+":"+token.slice(0,12)))return quotePublicJson({ok:false,message:"Please wait before downloading again."},429);
 try{const found=await publicFormalPdf(token,await onlineQuoteStore());return found?formalPdfResponse(found.link,found.artifact):unavailable()}catch{return transient()}
}
export async function handleStaffFormalPdf(request:Request):Promise<Response>{
 if(!formalPdfEnabled())return unavailable();
 const id=new URL(request.url).searchParams.get("id")??"";
 if(!/^[a-f0-9-]{36}$/i.test(id))return unavailable();
 try{const found=await staffFormalPdf(id,await onlineQuoteStore());return found?formalPdfResponse(found.link,found.artifact):unavailable()}catch{return transient()}
}

export async function handleStaffFormalPairEmail(request:Request):Promise<Response>{
 if(!formalPdfEnabled())return unavailable();
 const b=await request.json().catch(()=>null) as {quoteLinkId?:unknown;token?:unknown}|null;
 if(!b||typeof b.quoteLinkId!=="string"||typeof b.token!=="string")return unavailable();
 try{
   const found=await publicFormalPdf(b.token,await onlineQuoteStore());
   if(!found||found.link.id!==b.quoteLinkId||found.link.status!=="published")return unavailable();
   const bytes=await renderFormalPairEml(found.link,found.artifact,b.token);
   const filename=found.link.quoteId.replace(/[^A-Za-z0-9_-]/g,"")+".eml";
   return new Response(new Uint8Array(bytes),{headers:{"content-type":"message/rfc822","content-disposition":'attachment; filename="'+filename+'"',"cache-control":"no-store, private","x-robots-tag":"noindex, nofollow","x-content-type-options":"nosniff"}});
 }catch{return transient()}
}
