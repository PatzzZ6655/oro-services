import type {Business} from "@/lib/jobs-app/types";
import {nativeQuoteWordAllowed} from "@/lib/platform/drive/quote-word";
import {driveFullAccessToken} from "@/lib/platform/drive/token";
import {existingQuoteDriveNames} from "@/lib/platform/drive/quote-names";
import {ownedDocumentNumbers} from "@/lib/platform/cutover/owned-document-numbers";
import {highestQuoteSequence} from "@/lib/jobs-app/quote-doc";
import {verifiedLiveCatalogueContext} from "./live-admission";
import {requireClassifiedLiveMaterials} from "./library-review";
import {prepareCatalogueDocument,priorCatalogueDocuments,executePreparedCatalogueDraft} from "./document-preflight";
import {reserveCatalogueDraft,registerVerifiedCatalogueDraft} from "./document-reservation";
import {catalogueFormalQuoteFields} from "@/lib/platform/quotes/online/catalogue-formal-draft";
import {verifyCatalogueQuoteTemplate,writeCatalogueQuoteCopy,type VerifiedQuoteSource} from "@/lib/platform/drive/catalogue-quote";

export async function createReviewedCatalogueQuote(input:{business:Business;jobId:string;quotePricing:string;pricing:unknown;scope:string;fetchImpl:typeof fetch}):Promise<{status:number;body:Record<string,unknown>}>{
 const fail=(message:string,status=409)=>({status,body:{ok:false,mode:"quoteCreate",message}});
 if(input.quotePricing!=="one"||!input.scope.trim())return fail("Confirm a single-price quotation scope first.",400);
 const payload=input.pricing&&typeof input.pricing==="object"?input.pricing as Record<string,unknown>:{};
 let context:Awaited<ReturnType<typeof verifiedLiveCatalogueContext>>;
 try{context=await verifiedLiveCatalogueContext({business:input.business,jobId:input.jobId,documentKind:"quote"});}catch{return fail("Verified library or job unavailable. No number was reserved.",503);}
 if(!nativeQuoteWordAllowed(process.env,context.job.contacts.map(c=>c.phone))||!/^\S+@\S+\.\S+$/.test(context.job.pmEmail.trim()))return fail("The verified native quotation path or recipient is unavailable.",403);
 let plan;
 try{requireClassifiedLiveMaterials(context.identity,payload.selection);plan=prepareCatalogueDocument({identity:context.identity,selection:payload.selection,reviewHash:payload.reviewHash,quotePricing:"one"},context.versions,await priorCatalogueDocuments(context.query,context.identity.jobId));catalogueFormalQuoteFields(plan,input.scope);}catch{return fail("Reviewed prices changed, or an existing financial document requires review. No number was reserved.");}
 const token=await driveFullAccessToken(input.fetchImpl).catch(()=>null);if(!token)return fail("Quotation storage unavailable.",503);
 let highest:number;
 try{const names=await Promise.all([ownedDocumentNumbers(context.query,input.business,"quote"),existingQuoteDriveNames({business:input.business,driveToken:token,fetchImpl:input.fetchImpl})]);highest=highestQuoteSequence(input.business,names.flat());}catch{return fail("Quotation number sequence unavailable. No number was reserved.",503);}
 let template:Awaited<ReturnType<typeof verifyCatalogueQuoteTemplate>>,source:VerifiedQuoteSource|undefined,reservationId="";
 try{
  const draft=await executePreparedCatalogueDraft({plan,verifyTemplate:async()=>{template=await verifyCatalogueQuoteTemplate({token,business:input.business,fetchImpl:input.fetchImpl});},reserve:async candidate=>{const r=await reserveCatalogueDraft(context.query,candidate,highest);reservationId=r.reservationId;return r;},copyAndFill:async(candidate,r)=>{const result=await writeCatalogueQuoteCopy({plan:candidate,number:r.number,scope:input.scope,customer:context.job.customer,address:context.job.address,recipientEmail:context.job.pmEmail.trim(),token,template,fetchImpl:input.fetchImpl});source=result.source;return result;},register:(candidate,r,docId)=>registerVerifiedCatalogueDraft(context.query,candidate,r,docId,{customer:context.job.customer,address:context.job.address},source)});
  return {status:200,body:{ok:true,mode:"quoteCreate",status:"created",pageId:reservationId,quoteId:draft.number,docId:draft.docId,docUrl:"https://docs.google.com/document/d/"+draft.docId+"/edit",cataloguePricingCreated:true,message:"Verified quotation draft saved. Review the original document and prepare the existing formal PDF + online link. Nothing was sent."}};
 }catch{return fail(reservationId?"Quotation number reserved; document verification or filing requires review. Do not create another copy.":"Quotation template could not be verified. No number was reserved.");}
}
