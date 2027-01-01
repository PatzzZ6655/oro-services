import { jobsJson,requireJobsUser } from "@/lib/jobs-app/guard";
import { isBusiness } from "@/lib/jobs-app/types";
import { openCandidateLibrary,openCandidatePriceContext,serviceLibraryCandidateEnabled } from "@/lib/platform/service-catalogue/library-runtime";
import { catalogueDocumentsLiveOn,cataloguePreviewOn,verifiedLiveCatalogueContext,verifiedLiveCatalogueLibrary,verifiedPreviewCatalogueContext,verifiedPreviewCatalogueLibrary } from "@/lib/platform/service-catalogue/live-admission";
import { reviewLibraryPrice,requireClassifiedLiveMaterials } from "@/lib/platform/service-catalogue/library-review";
import { catalogueAsOf } from "@/lib/platform/service-catalogue/library";

export const maxDuration=30;
/** Read/review only. Production preview returns no reusable document-creation review hash. */
export async function POST(request:Request){
 const deny=await requireJobsUser(request);if(deny)return deny;
 const live=catalogueDocumentsLiveOn();
 const preview=!live&&cataloguePreviewOn();
 if(!live&&!preview&&!serviceLibraryCandidateEnabled())return jobsJson({ok:false,message:"The service library is not enabled."},403);
 const body=await request.json().catch(()=>null) as Record<string,unknown>|null;
 if(body?.action==="library"){
   try{const context=await (live?verifiedLiveCatalogueLibrary():preview?verifiedPreviewCatalogueLibrary():openCandidateLibrary());return jobsJson({ok:true,orgId:context.orgId,asOf:context.asOf,versions:context.versions.map(({approvedBy,approvalRef,...row})=>row)});}
   catch{return jobsJson({ok:false,message:"The service library has no verified rates yet."},503);}
 }
 if(!body||!isBusiness(body.business)||typeof body.jobId!=="string"||!["general_invoice","quote"].includes(String(body.documentKind))||!["list","review"].includes(String(body.action)))return jobsJson({ok:false,message:"Choose a verified document and job."},400);
 let context:Awaited<ReturnType<typeof openCandidatePriceContext>>|Awaited<ReturnType<typeof verifiedLiveCatalogueContext>>|Awaited<ReturnType<typeof verifiedPreviewCatalogueContext>>;
 try{context=await (live?verifiedLiveCatalogueContext:preview?verifiedPreviewCatalogueContext:openCandidatePriceContext)({business:body.business,jobId:body.jobId,documentKind:body.documentKind as "general_invoice"|"quote"});}
 catch{return jobsJson({ok:false,message:"The verified service library or job is unavailable. No amount was changed."},503);}
 const rates=context.versions.map(v=>{const {approvedBy:_actor,approvalRef:_approval,...row}=v as typeof v&{approvedBy?:string;approvalRef?:string};return row;});
 if(body.action==="list")return jobsJson({ok:true,identity:context.identity,versions:catalogueAsOf(rates,context.identity.orgId,context.identity.asOf)});
 try{if(live||preview)requireClassifiedLiveMaterials(context.identity,body.selection);const review=reviewLibraryPrice(context.identity,body.selection,rates);return jobsJson({ok:true,identity:context.identity,...(preview?{snapshot:review.snapshot,previewOnly:true}:review)});}
 catch{return jobsJson({ok:false,message:"Review the selected service, actual time, unit or custom price."},422);}
}
