import type { Business } from "@/lib/jobs-app/types";
import { invoiceModuleOpen } from "@/lib/platform/test-job";
import { invoiceLive } from "@/lib/platform/test-job";
import { a10Enabled,selectA10Template,verifyA10Template } from "@/lib/platform/invoices/a10-production-template";
import { driveFullAccessToken } from "@/lib/platform/drive/token";
import { existingInvoiceNames } from "@/lib/platform/invoices/live-numbers";
import { readSequenceNext } from "@/lib/platform/invoices/sequence";
import { highestInvoiceSequence } from "@/lib/platform/billing/invoice-number";
import { requireClassifiedLiveMaterials } from "./library-review";
import { verifiedLiveCatalogueContext } from "./live-admission";
import { prepareCatalogueDocument,priorCatalogueDocuments,executePreparedCatalogueDraft } from "./document-preflight";
import { registerVerifiedCatalogueDraft,reserveCatalogueDraft } from "./document-reservation";
import { writeCatalogueGeneralInvoiceCopy,type CatalogueInvoiceNarrative } from "@/lib/platform/drive/catalogue-invoice";

/** Real handler is not admitted while the isolated-only schema is absent.
 * No fallback to old manual amount or existing invoice is permitted. */
export async function createReviewedCatalogueInvoice(input:{
 business:Business;jobId:string;invoiceType:string;pricing:unknown;narrative:CatalogueInvoiceNarrative;fetchImpl:typeof fetch;
}):Promise<{status:number;body:Record<string,unknown>}>{
 const rejected=(message:string,status=409)=>({status,body:{ok:false,message,mode:"invoiceCreate"}});
 if(input.invoiceType!=="general")return rejected("Only new standalone General invoices are eligible for catalogue pricing.");
 if(!invoiceLive()||!invoiceModuleOpen(false)||!a10Enabled())return rejected("The reviewed General invoice path is not enabled.",403);
 if(!input.narrative.primaryObjective.trim()&&!input.narrative.tasks.some(task=>task.text.trim()))return rejected("Enter confirmed work before creating the invoice.",400);
 const payload=input.pricing&&typeof input.pricing==="object"?input.pricing as Record<string,unknown>:{};
 let context:Awaited<ReturnType<typeof verifiedLiveCatalogueContext>>;
 try{context=await verifiedLiveCatalogueContext({business:input.business,jobId:input.jobId,documentKind:"general_invoice"});}
 catch{return rejected("The verified price library or work order is not ready. No number was reserved.",503);}
 let plan;
 try{requireClassifiedLiveMaterials(context.identity,payload.selection);plan=prepareCatalogueDocument({identity:context.identity,selection:payload.selection,reviewHash:payload.reviewHash,invoiceType:"general"},context.versions,await priorCatalogueDocuments(context.query,context.identity.jobId));}
 catch{return rejected("The job already has financial documents or the reviewed price changed. Review before creating anything.");}
 const selected=selectA10Template({business:context.identity.business,kind:"general",realInvoice:true});
 if(selected.mode!=="v4")return rejected("Verified General invoice template unavailable. No number was reserved.",503);
 const token=await driveFullAccessToken(input.fetchImpl).catch(()=>null);
 if(!token)return rejected("Document storage is unavailable. No number was reserved.",503);
 let externalHighest:number;
 try{
   const names=await existingInvoiceNames({business:context.identity.business,driveToken:token});
   externalHighest=highestInvoiceSequence(context.identity.business,names,await readSequenceNext(context.query,context.identity.business));
 }catch{return rejected("Invoice sequence could not be verified. No number was reserved.",503);}
 let reserved=false;
 try{
   const result=await executePreparedCatalogueDraft({
     plan,
     verifyTemplate:()=>verifyA10Template(selected.template,token,input.fetchImpl),
     reserve:async candidate=>{const result=await reserveCatalogueDraft(context.query,candidate,externalHighest);reserved=true;return result;},
     copyAndFill:(candidate,reservation)=>writeCatalogueGeneralInvoiceCopy({plan:candidate,record:selected.template,number:reservation.number,customer:context.job.customer,address:context.job.address,narrative:input.narrative,token,fetchImpl:input.fetchImpl,env:process.env}),
     register:(candidate,reservation,docId)=>registerVerifiedCatalogueDraft(context.query,candidate,reservation,docId,{customer:context.job.customer,address:context.job.address}),
   });
   return {status:200,body:{ok:true,status:"created",mode:"invoiceCreate",invoiceNumber:result.number,docId:result.docId,docUrl:"https://docs.google.com/document/d/"+result.docId,isTest:false,cataloguePricingCreated:true,templateCheck:"Reviewed catalogue amount table verified",notionUrl:"",invoicePageId:"",message:"Verified catalogue invoice draft created. No PDF was sent."}};
 }catch{return rejected(reserved?"The invoice number was reserved but the draft was not fully verified. Review the reservation before retrying; do not create another copy.":"The document or price review could not be verified. No number was reserved.",409);}
}
