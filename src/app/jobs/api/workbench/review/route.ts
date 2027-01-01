import {jobsCookieValue,readJobsSession} from "@/lib/jobs-app/session";
import {visibleA12Snapshot} from "@/lib/platform/workbench/workflow-overlay";
import {requireJobsUser} from "@/lib/jobs-app/guard";
import {isBusiness} from "@/lib/jobs-app/types";
import {a12Enabled} from "@/lib/platform/workbench/a12/schema";
import {openA12Query} from "@/lib/platform/workbench/a12/runtime";
import {reviewA12Item,chooseA12Match,reopenA12Match,acknowledgeA12Unrouted,A12Conflict} from "@/lib/platform/workbench/a12/store";
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store, private"}});
export async function POST(request:Request){
 const denied=await requireJobsUser(request);if(denied)return denied;
 if(!a12Enabled())return json({ok:false,message:"Durable workbench review is disabled."},404);
 const b=await request.json().catch(()=>null) as Record<string,unknown>|null;
 const session=await readJobsSession(jobsCookieValue(request));
 const email=session?.email??"";
 if(b&&b.action==="ack_unrouted"){
  if(!Number.isSafeInteger(b.revision)||typeof b.messageId!=="string"||!b.messageId)return json({ok:false,message:"Invalid unassigned message review."},400);
  try{const query=await openA12Query();const state=await acknowledgeA12Unrouted(query,{revision:Number(b.revision),messageId:b.messageId});return json({ok:true,snapshot:await visibleA12Snapshot(state,query,email,"all"),sent:false,message:"Unassigned message marked reviewed; no company chosen or email sent."})}
  catch(e){return json({ok:false,message:"Message may have changed or been reviewed. Refresh before retrying."},e instanceof A12Conflict?409:503)}
 }
 if(b?.action==="reopen_match"){
  if(!Number.isSafeInteger(b.revision)||!isBusiness(b.business)||typeof b.idempotencyKey!=="string"||typeof b.evidenceSnapshotHash!=="string")return json({ok:false,message:"Invalid match request."},400);
  try{const query=await openA12Query();const state=await reopenA12Match(query,{revision:Number(b.revision),business:b.business,idempotencyKey:b.idempotencyKey,evidenceSnapshotHash:b.evidenceSnapshotHash});
      return json({ok:true,snapshot:await visibleA12Snapshot(state,query,email,b.filter),sent:false,message:"Evidence match reopened for review. No official job changed."})}
  catch(e){return json({ok:false,message:"Match may have changed. Refresh before retrying."},e instanceof A12Conflict?409:503)}
 }
 if(b?.action==="choose_match"){
  if(!Number.isSafeInteger(b.revision)||!isBusiness(b.business)||typeof b.idempotencyKey!=="string"||typeof b.evidenceSnapshotHash!=="string"||
     !(b.jobId===null||typeof b.jobId==="string"&&b.jobId.length>0))return json({ok:false,message:"Invalid match choice."},400);
  try{const query=await openA12Query();const state=await chooseA12Match(query,{revision:Number(b.revision),business:b.business,idempotencyKey:b.idempotencyKey,evidenceSnapshotHash:b.evidenceSnapshotHash,jobId:b.jobId});
      return json({ok:true,snapshot:await visibleA12Snapshot(state,query,email,b.filter),sent:false,message:"Match choice saved for workbench evidence only. Nothing was sent or changed on the official job."})}
  catch(e){return json({ok:false,message:"Match decision may have changed. Refresh before choosing."},e instanceof A12Conflict?409:503)}
 }
 if(!b||!Number.isSafeInteger(b.revision)||!isBusiness(b.business)||typeof b.idempotencyKey!=="string"||typeof b.evidenceSnapshotHash!=="string"||!(b.action==="approve"||b.action==="dismiss"))return json({ok:false,message:"Invalid review request."},400);
 try{
  const query=await openA12Query();const state=await reviewA12Item(query,{revision:Number(b.revision),business:b.business,idempotencyKey:b.idempotencyKey,evidenceSnapshotHash:b.evidenceSnapshotHash,action:b.action});
  return json({ok:true,snapshot:await visibleA12Snapshot(state,query,email,b.filter),sent:false,message:"Review decision saved. Nothing was executed or sent."});
 }catch(e){return json({ok:false,message:e instanceof A12Conflict?"Review evidence changed. Refresh before retrying.":"Review may have been saved or is unavailable. Refresh before retrying."},e instanceof A12Conflict?409:503)}
}
