import {withMatchOptions} from "../match-options";
import type {Business} from "@/lib/jobs-app/types";
import type {Query} from "@/lib/jobs/queries";
import {buildWorkbenchSnapshot,parseWorkbenchBusiness} from "@/lib/platform/workbench/aggregator";
import {readPlatformWorkbench,SQL_WORKBENCH_VISIBLE_JOB_J} from "@/lib/platform/workbench/connectors/platform-reader";
import {assertA12JobCoverage} from "./coverage";
import {type PlatformReadResult,type SourceHealthChip,defaultCursor} from "@/lib/platform/workbench/connectors/types";
import {reconcileWorkbenchEvidence,resolvedEvidenceMatch} from "@/lib/platform/workbench/reconcile";
import {buildReviewItem,uniqueReviewItems,sortReviewQueue} from "@/lib/platform/workbench/review";
import {summarizeJobIntelligence} from "@/lib/platform/workbench/intelligence/summarizer";
import {canonicalJson} from "@/lib/platform/quotes/online/hash";
import {filterTrackerJobs,isUrgentJob} from "@/lib/platform/workbench/job-facade";
import type {WorkbenchCalendarEvent,WorkbenchEvidenceEvent,WorkbenchMatchChoice,WorkbenchReviewItem,WorkbenchSource,WorkbenchSyncCursor,WorkbenchSnapshot} from "@/lib/platform/workbench/types";
import {createA12CalendarClient,mergeCalendarBatch,type A12CalendarClient} from "./calendar";
import {createA12GmailClient,evidenceFromGmail,type A12GmailClient} from "./gmail";
import {commitA12State,emptyA12State,loadA12State,type A12State} from "./store";
const companies=["emoro","emporo"] as const;
const msDay=86400000;
function cursorFor(state:A12State,source:WorkbenchSource,business:Business,now:string){return state.cursors.find(c=>c.source===source&&c.business===business)??defaultCursor(source,business,now,new Date(Date.parse(now)-14*msDay).toISOString())}
function setCursor(s:A12State,row:WorkbenchSyncCursor){s.cursors=s.cursors.filter(c=>!(c.source===row.source&&c.business===row.business));s.cursors.push(row)}
function good(prior:WorkbenchSyncCursor,now:string,start:string,end:string,token:string):WorkbenchSyncCursor{return {...prior,windowStart:start,windowEnd:end,cursorToken:token,lastSuccessAt:now,lastError:"",status:"healthy"}}
function bad(prior:WorkbenchSyncCursor,message:string):WorkbenchSyncCursor{return {...prior,status:"stale",lastError:message}}
function bounded<T>(p:Promise<T>,ms:number):Promise<T>{
 let timer:ReturnType<typeof setTimeout>;return Promise.race([p,new Promise<T>((_,rej)=>timer=setTimeout(()=>rej(new Error("Source timed out; cursor unchanged.")),ms))]).finally(()=>clearTimeout(timer!))
}
const key=(e:WorkbenchEvidenceEvent)=>e.source+":"+e.business+":"+e.externalId;
function mergedEvidence(state:A12State,incoming:WorkbenchEvidenceEvent[],now:string){
 const old=new Map(state.evidence.map(e=>[key(e),e]));
 const immutable=(e:WorkbenchEvidenceEvent)=>canonicalJson({source:e.source,business:e.business,id:e.externalId,thread:e.threadId,summary:e.summary,body:e.body??"",occurredAt:e.occurredAt});
 for(const event of incoming){const previous=old.get(key(event));if(previous&&immutable(previous)!==immutable(event))throw Error("Source evidence identity changed.");if(!previous)old.set(key(event),event)}
 return [...old.values()].filter(e=>Date.parse(e.occurredAt)>=Date.parse(now)-45*msDay);
}
function knownFrom(s:A12State){return s.jobs.flatMap(j=>j.calendarEventId?[{eventId:j.calendarEventId,business:j.business,jobId:j.jobId,start:j.scheduled,address:j.address}]:[])}
function chips(s:A12State,now:string):SourceHealthChip[]{
 return (["platform","gmail","calendar"] as const).map(source=>{
 const rows=companies.map(b=>cursorFor(s,source,b,now));
 const stale=rows.some(c=>c.status!=="healthy"||!c.lastSuccessAt||Date.parse(now)-Date.parse(c.lastSuccessAt)>30*60000)||(source==="gmail"&&s.unrouted>0);
 const error=rows.find(c=>c.lastError)?.lastError??(source==="gmail"&&s.unrouted? s.unrouted+" work messages need brand/job confirmation.":"");
 return {source,label:source==="gmail"?"Gmail":source==="calendar"?"Calendar":"Platform",status:stale?"stale":"live",dataStale:stale,lastError:error};
 });
}
function calendarView(s:A12State,now=new Date().toISOString()):WorkbenchCalendarEvent[]{
 return s.calendar.filter(v=>v.state!=="cancelled").map(v=>{const c=cursorFor(s,"calendar",v.business,now);const fresh=c.status==="healthy"&&!!c.lastSuccessAt&&Date.parse(now)-Date.parse(c.lastSuccessAt)<=30*60000;const matches=s.jobs.filter(j=>j.business===v.business&&j.calendarEventId===v.eventId);const job=matches.length===1?matches[0]:undefined;return {...v,jobId:job?.jobId,verification:v.state==="confirmed"&&fresh&&!!job?"confirmed":"unverified"}});
}
export function a12Snapshot(state:A12State,business:unknown="all",now=new Date().toISOString()):WorkbenchSnapshot{
 const sources=chips(state,now),stale=sources.some(c=>c.dataStale);
 const snapshot=buildWorkbenchSnapshot({jobs:state.jobs,evidence:state.evidence,calendarEvents:calendarView(state,now),cursors:state.cursors,activity:state.activity,
   seedReviews:state.reviews,choices:state.matchChoices,business:parseWorkbenchBusiness(business),now,sourceMode:stale?"stale":"live",sources});
 // Authoritative durable queue only: dismissed/superseded items do not reappear from preview recomputation.
 snapshot.review.items=withMatchOptions(sortReviewQueue(state.reviews.filter(i=>i.status!=="dismissed"&&(snapshot.business==="all"||i.business===snapshot.business))),state.jobs,state.evidence,state.matchChoices,state.cursors,now);
 snapshot.review.empty=snapshot.review.items.length===0;
 snapshot.durable=true;snapshot.revision=state.revision;snapshot.unrouted=state.unrouted;
 if(snapshot.business==="all")snapshot.unroutedEvidence=state.unroutedMessages.slice(0,50).map(m=>({id:m.id,threadId:m.threadId,subject:(m.headers.subject??"Work message").slice(0,200),occurredAt:m.internalDate}));
 snapshot.dataStale=stale;snapshot.staleBanner=stale?"Stale Data — verify before acting":"";snapshot.staleBannerZh=stale?"数据需要核实":"";
 snapshot.sync={...snapshot.sync,dataStale:stale,banner:snapshot.staleBanner,bannerZh:snapshot.staleBannerZh,cursors:state.cursors.map(c=>({...c,cursorToken:""}))};
 // The browser never receives raw provider cursor tokens.
 for(const card of snapshot.tracker.jobs){
   const job=state.jobs.find(j=>j.jobId===card.jobId&&j.business===card.business);
   if(!job)continue;
   const hints=state.evidence.filter(e=>e.business===job.business&&e.deadlineHint&&resolvedEvidenceMatch(e,state.jobs,state.matchChoices).matchedJobId===job.jobId).sort((a,b)=>Date.parse(b.occurredAt)-Date.parse(a.occurredAt));
   if(hints.length){card.emailDeadlineHint=hints[0]!.deadlineHint;card.emailDeadlineEvidence=hints[0]!.externalId}
 }
 return snapshot;
}
export async function a12Intelligence(state:A12State,business:unknown,now=new Date().toISOString()){
 const stale=chips(state,now).some(x=>x.dataStale);
 const jobs=filterTrackerJobs(state.jobs,parseWorkbenchBusiness(business));
 const summaries=await Promise.all(jobs.map(job=>{
   const evidence=state.evidence.filter(e=>e.business===job.business&&resolvedEvidenceMatch(e,state.jobs,state.matchChoices).matchedJobId===job.jobId);
   return summarizeJobIntelligence({job,evidence,verifiedEvidenceIds:evidence.map(e=>e.source+":"+e.business+":"+e.externalId),calendarEvents:calendarView(state,now),dataStale:stale,now},{env:{}});
 }));
 return {summaries,stale};
}
async function deriveReviews(state:A12State,now:string):Promise<WorkbenchReviewItem[]>{
 const cv=calendarView(state,now);const r=reconcileWorkbenchEvidence({jobs:state.jobs,evidence:state.evidence,calendarEvents:cv,cursors:state.cursors,choices:state.matchChoices,now});
 const {summaries,stale}=await a12Intelligence(state,"all",now);
 const derived:WorkbenchReviewItem[]=[];
 for(const s of summaries){
   const job=state.jobs.find(j=>j.jobId===s.jobId&&j.business===s.business);if(!job)continue;
   // Only exception/due/received-reply, not a queue entry for every normal job.
   const actionable=isUrgentJob(job)||/chase timer|scheduled visit time has passed|latest matched email includes a quotation|booking unverified|intro step is still missing|intro sent; access\/booking not verified/i.test(s.currentBlocker);
   if(!actionable)continue;
   if(isUrgentJob(job)&&stale){
     derived.push(buildReviewItem({business:s.business,jobId:s.jobId,kind:"booking_conflict",priority:"urgent",title:"Urgent job — verify now",summary:"Platform indicates urgent safety priority; other sources may be stale. Review the original job.",evidenceSource:"platform",evidenceSnapshotHash:s.evidenceSnapshotHash,createdAt:now,payload:{sends:false}}));
     continue;
   }
   if(stale)continue;
   if(!s.draft){
     if(/^Intro sent; access\/booking not verified|^Latest matched email includes a quotation/i.test(s.currentBlocker))
       derived.push(buildReviewItem({business:s.business,jobId:s.jobId,kind:"email_draft",priority:"normal",title:s.currentBlocker,summary:s.suggestedNextStep,evidenceSource:"intelligence",evidenceSnapshotHash:s.evidenceSnapshotHash,createdAt:now,payload:{previewOnly:true,sends:false,evidenceIds:s.evidenceIds}}));
     continue;
   }
   derived.push(buildReviewItem({business:s.business,jobId:s.jobId,kind:s.draft.kind,priority:isUrgentJob(job)?"urgent":"normal",title:s.currentBlocker,summary:s.draft.body,evidenceSource:"intelligence",evidenceSnapshotHash:s.evidenceSnapshotHash,createdAt:now,payload:{draft:s.draft,previewOnly:true,sends:false,evidenceIds:s.evidenceIds}}));
 }
 // One live queue item per job and review kind. Distinct unbound emails are
 // retained individually; explicit cancellations outrank less certain claims.
 const resolved=state.reviews.filter(i=>{
   if(i.kind!=="ambiguous_match"||i.status!=="approved"||!i.payload.matchChoice)return false;
   const c=i.payload.matchChoice as WorkbenchMatchChoice;
   const e=state.evidence.find(event=>event.source===c.source&&event.business===c.business&&event.externalId===c.externalId);
   if(!e)return false;
   const m=resolvedEvidenceMatch(e,state.jobs,state.matchChoices);
   return (m.choiceState==="selected"||m.choiceState==="none")&&m.choiceVersion===c.version;
 });
 const ranked=uniqueReviewItems([...r.reviewItems,...derived,...resolved]);
 const evidenceTime=(item:WorkbenchReviewItem)=>{const id=item.payload.externalId;return typeof id==="string"?Date.parse(state.evidence.find(e=>e.business===item.business&&e.externalId===id)?.occurredAt??"")||0:Date.parse(item.createdAt)||0};
 const priority=(i:WorkbenchReviewItem)=>/explicit|cancellation|urgent job/i.test(i.title+" "+i.summary)?2:i.priority==="urgent"?1:0;
 ranked.sort((a,b)=>priority(b)-priority(a)||evidenceTime(b)-evidenceTime(a)||a.idempotencyKey.localeCompare(b.idempotencyKey));
 const seen=new Set<string>();return ranked.filter(i=>{const k=i.jobId?i.business+":"+i.jobId+":"+i.kind:i.idempotencyKey;if(seen.has(k))return false;seen.add(k);return true});

}
export type A12SyncInput={query:Query;org?:string;business?:unknown;now?:string;timeoutMs?:number;platformReader?:()=>Promise<PlatformReadResult>;gmail?:A12GmailClient;calendar?:A12CalendarClient};
/** Read external sources outside a short CAS transaction. On partial/timeout, preserve
 * the last verified cursor/evidence. No external write, action execution or Slack changes. */
export async function runA12Sync(input:A12SyncInput){
 const now=input.now??new Date().toISOString(),org=input.org??"oro",timeout=input.timeoutMs??25000;
 const prior=await loadA12State(input.query,org,now),next: A12State=structuredClone(prior);next.updatedAt=now;
 const start=new Date(Date.parse(now)-14*msDay).toISOString(),end=new Date(Date.parse(now)+45*msDay).toISOString();
 const platform=await bounded((input.platformReader??(()=>readPlatformWorkbench({query:input.query,strict:true})))(),timeout).catch(()=>null);
 if(platform?.mode==="live"){
   // A successful SQL call can still hide rows due to RLS. Never advance any
   // source cursor or replace the durable snapshot when coverage is unproved.
   await assertA12JobCoverage(input.query,prior.jobs,platform.jobs,SQL_WORKBENCH_VISIBLE_JOB_J);
   next.jobs=platform.jobs;next.activity=platform.activity;
   for(const b of companies)setCursor(next,good(cursorFor(prior,"platform",b,now),now,start,now,""));
 }else for(const b of companies)setCursor(next,bad(cursorFor(prior,"platform",b,now),"Platform source unavailable; prior jobs retained."));
 const known=knownFrom(next),gmail=input.gmail??createA12GmailClient(),calendar=input.calendar??createA12CalendarClient();
 // Shared primary mailbox single high-water read. If legacy/mismatched cursors exist, full resync.
 const g0=cursorFor(prior,"gmail","emoro",now),g1=cursorFor(prior,"gmail","emporo",now);
 const gtoken=g0.cursorToken&&g0.cursorToken===g1.cursorToken?g0.cursorToken:"";
 const gmailTask=(async()=>{
  if(!gmail.configured){for(const b of companies)setCursor(next,bad(cursorFor(prior,"gmail",b,now),"Dedicated Gmail read-only credentials not configured."));return}
  try{
   const lastSuccess=[g0.lastSuccessAt,g1.lastSuccessAt].filter(Boolean).map(Date.parse);
   const earliest=Math.min(Date.parse(start),...lastSuccess.map(t=>t-msDay));
   if(earliest<Date.parse(now)-45*msDay)throw Error("Gmail history exceeds retained recovery window; manual reconciliation required.");
   const recoveryStart=new Date(earliest).toISOString();
   const batch=await bounded(gmail.read(gtoken,recoveryStart,now,next.jobs.flatMap(j=>j.emailThreadId?[j.emailThreadId]:[])),timeout);
   if(!/^\d{1,40}$/.test(batch.historyId))throw Error("Invalid Gmail cursor");
   const messages=new Map([...prior.unroutedMessages,...batch.messages].map(m=>[m.id,m]));
   const ack=prior.acknowledgedUnrouted.filter(x=>Date.parse(x.at)>=Date.parse(now)-45*msDay);const acked=new Set(ack.map(x=>x.id));
   const evidence:WorkbenchEvidenceEvent[]=[],unrouted=[];
   for(const m of messages.values()){
     const result=evidenceFromGmail(m,next.jobs);
     if(result==="unrouted"){if(!acked.has(m.id))unrouted.push(m)}
     else if(result!=="ignore")evidence.push(result);
   }
   if(unrouted.length>500)throw Error("Unrouted work message cap exceeded.");
   const merged=mergedEvidence(next,evidence,now);next.evidence=merged;next.unroutedMessages=unrouted;next.unrouted=unrouted.length;next.acknowledgedUnrouted=ack;
   for(const b of companies)setCursor(next,good(cursorFor(prior,"gmail",b,now),now,recoveryStart,now,batch.historyId));
  }catch{for(const b of companies)setCursor(next,bad(cursorFor(prior,"gmail",b,now),"Gmail incomplete or unavailable; prior cursor and evidence retained."))}
 })();
 const calTasks=companies.map(async b=>{
  const cursor=cursorFor(prior,"calendar",b,now);
  if(!calendar.configured){setCursor(next,bad(cursor,"Dedicated Calendar read-only credentials not configured."));return}
  try{
   // Periodically re-open a rolling full window; future visits outside old timeMax must enter.
   const roll=!!cursor.windowStart&&Date.parse(start)-Date.parse(cursor.windowStart)>7*msDay;
   const batch=await bounded(calendar.read(b,roll?"":cursor.cursorToken,start,end),timeout);
   if(!batch.nextToken)throw Error("Missing Calendar cursor");
   const merged=mergeCalendarBatch(prior.calendar,batch,b,known,now);
   const ev=mergedEvidence(next,merged.evidence,now);next.calendar=[...next.calendar.filter(e=>e.business!==b),...merged.records];next.evidence=ev;
   setCursor(next,good(cursor,now,batch.full?start:cursor.windowStart,batch.full?end:cursor.windowEnd,batch.nextToken));
  }catch{setCursor(next,bad(cursor,"Calendar incomplete or unavailable; prior cursor and events retained."))}
 });
 await Promise.all([gmailTask,...calTasks]);
 // A platform-bound visit not yet observed must be visible as unverified even on connector failure.
 for(const v of known)if(!next.calendar.some(e=>e.business===v.business&&e.eventId===v.eventId))next.calendar.push({eventId:v.eventId,business:v.business,jobId:v.jobId,address:v.address,start:v.start??"",summary:"Platform-linked visit not yet verified",state:"unverified",verification:"unverified",verifiedAt:""});
 next.sources=chips(next,now);next.reviews=await deriveReviews(next,now);
 const committed=await commitA12State(input.query,prior.revision,next,org);
 const snapshot=a12Snapshot(committed,input.business,now);
 const rec=reconcileWorkbenchEvidence({jobs:committed.jobs,evidence:committed.evidence,calendarEvents:calendarView(committed,now),cursors:committed.cursors,choices:committed.matchChoices,now});
 return {ok:true as const,dryRun:true as const,liveSend:false as const,writesDatabase:true as const,writesExternal:false as const,dataStale:snapshot.dataStale,sourceMode:snapshot.sourceMode,counts:{matched:rec.matches.filter(m=>m.matchStatus==="matched").length,ambiguous:rec.matches.filter(m=>m.matchStatus==="ambiguous_manual").length,unmatched:rec.matches.filter(m=>m.matchStatus==="unmatched").length,conflict:rec.reviewItems.length},cursors:snapshot.sync.cursors,sources:snapshot.sources,snapshot};
}

