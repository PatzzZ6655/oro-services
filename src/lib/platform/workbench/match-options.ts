import {formatMelbourneStamp,isActiveJob} from "./job-facade";
import {statusDisplayLabel} from "@/lib/jobs-app/status-display";
import {resolvedEvidenceMatch,similarAddress,matchChoiceSourcesFresh} from "./reconcile";
import type {JobCoreRecord,WorkbenchEvidenceEvent,WorkbenchMatchOption,WorkbenchMatchChoice,WorkbenchReviewItem,WorkbenchSyncCursor} from "./types";
const clean=(s?:string)=>(s??"").trim().toLowerCase();
const compact=(s?:string)=>clean(s).replaceAll("-","");

/** Display-only candidates from authoritative server snapshot, not browser data.
 * Retain cross-brand possibilities as visibly separate, never use them to bind.
 * No contact details, official status edits or persisted choices here. */
export function withMatchOptions(items:readonly WorkbenchReviewItem[],jobs:readonly JobCoreRecord[],evidence:readonly WorkbenchEvidenceEvent[],choices:readonly WorkbenchMatchChoice[]=[],cursors?:readonly WorkbenchSyncCursor[],now?:string):WorkbenchReviewItem[]{
 return items.map(item=>{
  if(item.kind!=="ambiguous_match")return item;
  const event=evidence.find(e=>e.business===item.business&&e.source===item.evidenceSource&&e.externalId===item.payload.externalId);
  if(!event)return {...item,matchOptions:[]};
  const match=resolvedEvidenceMatch(event,jobs,choices);
  if(match.payloadHash!==item.evidenceSnapshotHash)return {...item,matchOptions:[]};
  if(match.matchStatus!=="ambiguous_manual")return {...item,matchOptions:[],matchChoiceReady:match.matchStatus==="unmatched"&&match.choiceState!=="none"&&!!now&&!!cursors&&item.evidenceSource==="gmail"&&matchChoiceSourcesFresh(cursors,item.business,now)};
  const stored=Array.isArray(item.payload.candidateJobIds)?new Set(item.payload.candidateJobIds.filter((id):id is string=>typeof id==="string")):new Set<string>();
  const current=new Set(match.candidateJobIds);
  const options:{option:WorkbenchMatchOption;score:number}[]=[];
  const seen=new Set<string>();
  for(const job of jobs){
   const key=job.business+":"+job.jobId;
   if(seen.has(key)||!stored.has(job.jobId)||!current.has(job.jobId))continue;seen.add(key);
   const reasons:string[]=[];let score=0;
   if(job.business!==item.business){reasons.push("Different company — verify");score-=8;}
   if(event.calendarEventId&&job.calendarEventId===event.calendarEventId){reasons.push("Linked calendar event");score+=5;}
   if(event.boundJobId&&compact(job.jobId)===compact(event.boundJobId)){reasons.push("Previously linked job");score+=5;}
   if(clean(event.threadId)&&compact(job.emailThreadId)===compact(event.threadId)){reasons.push("Same email thread");score+=5;}
   if(clean(event.workOrderNumber)&&clean(job.workOrderNumber)===clean(event.workOrderNumber)){reasons.push("Same work order");score+=5;}
   if(event.address&&similarAddress(job.address,event.address)){reasons.push("Similar property address");score+=2;}
   const phone=(event.contactPhone??"").replace(/\D/g,""),jobPhone=job.tenantPhone.replace(/\D/g,"");
   if(phone.length>=8&&jobPhone.length>=8&&phone.slice(-8)===jobPhone.slice(-8)){reasons.push("Possible contact-number match");score+=1;}
   if(clean(event.contactName)&&clean(job.tenantName)===clean(event.contactName)){reasons.push("Same contact name");score+=1;}
   options.push({score,option:{jobId:job.jobId,business:job.business,workOrderNumber:job.workOrderNumber??"",address:job.address,title:job.title??"",createdLabel:formatMelbourneStamp(job.createdAt??""),active:isActiveJob(job),status:statusDisplayLabel(job.status),jobHref:`/jobs/job/${encodeURIComponent(job.jobId)}?business=${encodeURIComponent(job.business)}`,reasons}});
  }
  options.sort((a,b)=>b.score-a.score||a.option.business.localeCompare(b.option.business)||a.option.jobId.localeCompare(b.option.jobId));
  return {...item,matchOptions:options.map(v=>v.option),matchChoiceReady:!!now&&!!cursors&&item.evidenceSource==="gmail"&&matchChoiceSourcesFresh(cursors,item.business,now)};
 });
}
