import {jobsJson,originDenied} from "@/lib/jobs-app/guard";
import {jobsCookieValue,readJobsSession} from "@/lib/jobs-app/session";
import {isBusiness,type Business} from "@/lib/jobs-app/types";
import {normaliseBookTime} from "@/lib/job-status/book-slot";
import {executeVisitCommand,type WorkflowActor,type WorkflowTransactionStore,type VisitCommand} from "./authority";

type Dependencies={
  /** Canonical job and entity must be resolved on the server using the current
   * authenticated staff account and durable membership, not browser claims. */
  resolveActor:(email:string,business:Business,jobId:string)=>Promise<WorkflowActor|null>;
  store?:WorkflowTransactionStore;
  storeForActor?:(actor:WorkflowActor)=>WorkflowTransactionStore;
};
const identifier=(x:unknown):x is string=>typeof x==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const revision=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0;
const reason=(x:unknown):x is string=>typeof x==="string"&&x.trim().length>0&&x.length<=1000;
const record=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==="object"&&!Array.isArray(x);
/** Explicit command contract for the existing schedule/workspace surface.
 * The old booking payload is deliberately not inferred or silently converted.
 * This handler is not mounted on a production route until there is a real
 * scoped authority repository and all old writers are fenced. */
export function createWorkflowSchedulePost({resolveActor,store,storeForActor}:Dependencies){
  return async (request:Request):Promise<Response>=>{
    const denied=originDenied(request);if(denied)return denied;
    if(!request.headers.get("origin"))return jobsJson({ok:false,message:"Verify the request origin."},403);
    const session=await readJobsSession(jobsCookieValue(request));
    if(!session)return jobsJson({ok:false,message:"Sign in again."},401);
    const b:unknown=await request.json().catch(()=>null);
    if(!record(b)||!isBusiness(b.business)||!identifier(b.jobId)||
       !identifier(b.intentId)||!revision(b.expectedAuthorityRevision)||!revision(b.expectedCaseRevision)||
       b.mode!=="workflow"||b.notify!==false||!record(b.change)||
       Object.keys(b).some(k=>!["mode","jobId","business","intentId","expectedAuthorityRevision","expectedCaseRevision","notify","change"].includes(k)))
       return jobsJson({ok:false,message:"Review the visit and choose a specific action. Nothing was sent."},400);
    const c=b.change;
    if(!identifier(c.visitId))return jobsJson({ok:false,message:"Choose an exact visit."},400);
    let change:VisitCommand["change"];
    if(c.kind==="add"){
      if(Object.keys(c).some(k=>!["kind","visitId","itemIds","additionalReason"].includes(k))||!Array.isArray(c.itemIds)||!c.itemIds.length||!c.itemIds.every(identifier)||c.additionalReason!==undefined&&!reason(c.additionalReason))
        return jobsJson({ok:false,message:"Choose authorised work for the additional visit."},400);
      change={kind:"add",visitId:c.visitId,itemIds:c.itemIds,additionalReason:c.additionalReason as string|undefined};
    }else{
      if(!revision(c.expectedVisitRevision)||!reason(c.reason))return jobsJson({ok:false,message:"Confirm the visit revision and reason."},400);
      if(c.kind==="reschedule"){
        if(Object.keys(c).some(k=>!["kind","visitId","expectedVisitRevision","reason","date","time","agreed","appointmentEvidenceRef"].includes(k))||
           typeof c.date!=="string"||typeof c.time!=="string"||normaliseBookTime(c.time)!==c.time||typeof c.agreed!=="boolean"||c.agreed&&!reason(c.appointmentEvidenceRef)||!c.agreed&&c.appointmentEvidenceRef!==undefined)
          return jobsJson({ok:false,message:"Choose a valid proposed time or date only."},400);
        change={kind:"reschedule",visitId:c.visitId,expectedVisitRevision:c.expectedVisitRevision,reason:c.reason,date:c.date,time:c.time,agreed:c.agreed,appointmentEvidenceRef:c.appointmentEvidenceRef as string|undefined};
      }else if(c.kind==="cancel"){
        if(Object.keys(c).some(k=>!["kind","visitId","expectedVisitRevision","reason"].includes(k)))return jobsJson({ok:false,message:"Choose only the visit to cancel."},400);
        change={kind:"cancel",visitId:c.visitId,expectedVisitRevision:c.expectedVisitRevision,reason:c.reason};
      }else if(c.kind==="record_access"){
        if(Object.keys(c).some(k=>!["kind","visitId","expectedVisitRevision","reason","evidenceRef"].includes(k))||!reason(c.evidenceRef))
          return jobsJson({ok:false,message:"Record verified access evidence first."},400);
        change={kind:"record_access",visitId:c.visitId,expectedVisitRevision:c.expectedVisitRevision,reason:c.reason,evidenceRef:c.evidenceRef};
      }else if(c.kind==="record_no_access"||c.kind==="depart"||c.kind==="arrive"||c.kind==="complete"){
        if(Object.keys(c).some(k=>!["kind","visitId","expectedVisitRevision","reason"].includes(k)))return jobsJson({ok:false,message:"Choose only the visit for this attendance action."},400);
        change={kind:c.kind,visitId:c.visitId,expectedVisitRevision:c.expectedVisitRevision,reason:c.reason};
      }else return jobsJson({ok:false,message:"Action unavailable."},400);
    }
    let actor:WorkflowActor|null;
    try{actor=await resolveActor(session.email,b.business,b.jobId)}catch{return jobsJson({ok:false,message:"Job scope could not be verified."},503)}
    if(!actor||!actor.canEditVisit||actor.scope.legalEntityId!==b.business||actor.scope.jobId!==b.jobId)
      return jobsJson({ok:false,message:"Job scope is not authorised."},403);
    try{
      const selected=storeForActor?storeForActor(actor):store;
      if(!selected)throw Error("Workflow storage is not admitted.");
      const receipt=await executeVisitCommand(selected,actor,{intentId:b.intentId,expectedAuthorityRevision:b.expectedAuthorityRevision,expectedCaseRevision:b.expectedCaseRevision,change});
      return jobsJson({ok:true,receipt:{intentId:receipt.intentId,visitId:receipt.visitId,caseRevision:receipt.caseRevision},sends:false,mailed:false,message:"Visit recorded. No message sent."});
    }catch{
      return jobsJson({ok:false,message:"Visit could not be verified or saved. Refresh and review; do not repeat automatically.",sends:false,mailed:false},409);
    }
  }
}
