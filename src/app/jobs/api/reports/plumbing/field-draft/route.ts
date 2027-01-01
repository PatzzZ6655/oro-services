import {reportToEditableDraft} from "@/lib/platform/reports/plumbing/document-draft";
import { connection } from "next/server";
import { jobsJson,requireJobsUser } from "@/lib/jobs-app/guard";
import { jobsCookieValue,readJobsSession } from "@/lib/jobs-app/session";
import { isBusiness } from "@/lib/jobs-app/types";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { testBranchId } from "@/lib/platform/automations/types";
import { fieldDraftSchemaStatus } from "@/lib/platform/reports/plumbing/field-draft-schema";
import { resolveFieldDraftIdentity } from "@/lib/platform/reports/plumbing/field-draft-identity";
import { bindFieldDraft,emptyFieldDraft,fieldDraftEnabled,fieldDraftInputProblem,listFieldDrafts,readFieldDraft,saveFieldDraft,validAttendanceDate } from "@/lib/platform/reports/plumbing/field-draft-store";
import { prepareVerifiedReportArtifact } from "@/lib/platform/reports/plumbing/verified-report-artifact";
import { draftReportNumber } from "@/lib/platform/reports/plumbing/entities";
import { canonicalJson } from "@/lib/platform/quotes/online/hash";
import { listBoundReportPhotoChoices,readBoundReportPhotos } from "@/lib/jobs-app/photo-drive";

export const maxDuration=30;
export async function POST(request:Request){
 await connection();
 const denied=await requireJobsUser(request);if(denied)return denied;
 if(!fieldDraftEnabled())return jobsJson({ok:false,message:"Field report drafts are not enabled. Nothing was saved."},403);
 const actor=await readJobsSession(jobsCookieValue(request));if(!actor)return jobsJson({ok:false,message:"Sign in again."},401);
 const body=await request.json().catch(()=>null) as Record<string,unknown>|null;
 if(!body||!isBusiness(body.business)||typeof body.jobId!=="string"||!["list","load","save","photos","document-options","document-draft","pdf-preview"].includes(String(body.action)))return jobsJson({ok:false,message:"Choose a verified work order."},400);
 if(body.action!=="list"&&body.action!=="photos"&&!validAttendanceDate(body.attendanceDate))return jobsJson({ok:false,message:"Choose a valid attendance date."},400);
 const opened=await openBillingQuery();
 if(!opened||opened.branch!==testBranchId)return jobsJson({ok:false,message:"The report database could not be verified. Nothing was saved."},503);
 if(await fieldDraftSchemaStatus(opened.query)!=="ready")return jobsJson({ok:false,message:"Field report storage has not passed migration verification. Nothing was saved."},503);
 const identity=await resolveFieldDraftIdentity(opened.query,body.business,body.jobId,body.action==="save"?"write":"read");
 if(!identity)return jobsJson({ok:false,message:"Work order or billing entity could not be verified. Nothing was saved."},409);
 try{
  if(body.action==="photos"){const choices=await listBoundReportPhotoChoices({business:identity.business,jobId:identity.jobId});return jobsJson({ok:true,photos:choices??[],photoGalleryAvailable:choices!==null});}
  if(body.action==="list")return jobsJson({ok:true,dates:await listFieldDrafts(opened.query,identity),jobId:identity.jobId,address:identity.address});
  const date=body.attendanceDate as string;
  if(body.action==="pdf-preview"){
   // Render solely from the selected saved revision, never a client-provided report
   // or an invoice substitute. No document issuance, storage, send, or job mutation.
   const saved=await readFieldDraft(opened.query,identity,date);
   if(!saved)return jobsJson({ok:false,message:"Save the attendance report before previewing it."},404);
   if(!Number.isSafeInteger(body.expectedRevision)||body.expectedRevision!==saved.revision)return jobsJson({ok:false,message:"The saved report changed. Reopen the current revision."},409);
   const result=await prepareVerifiedReportArtifact(identity,saved.draft,`${draftReportNumber(identity.business)}_R${saved.revision}`,new Date(),ids=>readBoundReportPhotos({business:identity.business,jobId:identity.jobId,fileIds:ids}));
   if(!result.ok)return jobsJson({ok:false,error:result.reason,message:"Complete the report checks, record the work and verify the selected photos before previewing. No report was issued."},422);
   const current=await readFieldDraft(opened.query,identity,date);
   if(!current||current.revision!==saved.revision||canonicalJson(current.draft)!==canonicalJson(saved.draft))return jobsJson({ok:false,message:"The saved report changed during review. Reopen the current revision."},409);
   return new Response(Buffer.from(result.report.bytes),{status:200,headers:{"content-type":"application/pdf","content-disposition":`attachment; filename="${result.report.filename}"`,"cache-control":"private, no-store","x-oro-report-preview":"true","x-oro-report-revision":String(saved.revision)}});
  }
  if(body.action==="document-options"||body.action==="document-draft"){
   const saved=await readFieldDraft(opened.query,identity,date);
   if(!saved)return jobsJson({ok:false,message:"No saved report for this attendance."},404);
   if(body.action==="document-options")return jobsJson({ok:true,revision:saved.revision,issues:(saved.draft.locationDetails??[]).filter(r=>r.result==="issue_noted"&&r.observation.trim()).map(r=>({id:r.id,label:[r.level,r.area,r.element,r.observation].filter(Boolean).join(" / ")})),hasRecommendations:Boolean(saved.draft.recommendations.trim()),hasWork:Boolean(saved.draft.workCompleted.trim())});
   if(body.expectedRevision!==saved.revision)return jobsJson({ok:false,message:"The saved report changed. Select the current version again."},409);
   if(body.kind!=="invoice"&&body.kind!=="quote")return jobsJson({ok:false,message:"Choose invoice or quote."},400);
   const ids=body.selectedIssueIds??[];
   if(!Array.isArray(ids)||ids.some(x=>typeof x!=="string")||ids.length>100)return jobsJson({ok:false,message:"Choose the observed issues."},400);
   try{return jobsJson({ok:true,document:reportToEditableDraft({source:{orgId:"oro",business:identity.business,jobId:identity.jobId,attendanceDate:date,revision:saved.revision},report:saved.draft,kind:body.kind,selectedIssueIds:ids,includeRecommendations:body.includeRecommendations===true})});}catch{return jobsJson({ok:false,message:"Select verified performed work or outstanding issues. No prices were inferred."},422);}
  }
  if(body.action==="load"){
   const saved=await readFieldDraft(opened.query,identity,date);
   const choices=await listBoundReportPhotoChoices({business:identity.business,jobId:identity.jobId});
   return jobsJson({ok:true,draft:saved?.draft??emptyFieldDraft(identity,date),revision:saved?.revision??0,updatedAt:saved?.updatedAt??"",photos:choices??[],photoGalleryAvailable:choices!==null});
  }
  const revision=body.expectedRevision;
  if(!Number.isSafeInteger(revision)||Number(revision)<0||Number(revision)>=2147483646)return jobsJson({ok:false,message:"Draft version is missing. Reload before saving."},400);
  const photos=await listBoundReportPhotoChoices({business:identity.business,jobId:identity.jobId});
  const raw=body.draft&&typeof body.draft==="object"?body.draft as Record<string,unknown>:{};
  if(photos===null&&Array.isArray(raw.photos)&&raw.photos.length)return jobsJson({ok:false,message:"Photo gallery could not be verified. Your draft has not been saved."},503);
  const issue=fieldDraftInputProblem(raw,identity,date,new Set((photos??[]).map(photo=>photo.fileId)));
  if(issue)return jobsJson({ok:false,message:issue},422);
  const saved=await saveFieldDraft(opened.query,identity,date,Number(revision),bindFieldDraft(identity,date,raw),actor.email);
  if(!saved)return jobsJson({ok:false,message:"Another person saved this attendance report or the job changed. Your edits have not been overwritten. Reload and resolve the difference.",error:"draft_conflict"},409);
  return jobsJson({ok:true,...saved});
 }catch{return jobsJson({ok:false,message:"Field report storage is unavailable. If you were saving, open the saved version to verify the result before retrying. Your editor stays open."},503);}
}
