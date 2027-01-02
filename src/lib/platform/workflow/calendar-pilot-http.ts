import {createHash} from "node:crypto";
import {calendarDispatchDigest,validCalendarPresentation,type CalendarAdmission,type CalendarDispatchPlan} from "./calendar-dispatch-plan";
import {readCalendarDispatchReservation,reserveCalendarDispatchInTransaction,type CalendarDispatchReservation} from "./calendar-dispatch-reservation";
import {recordCalendarEvidenceInTransaction} from "./calendar-evidence";
import {projectCalendarSlot} from "./calendar-slot-projection";
import {type CaseIdentity} from "./work-scope";
import type {WorkflowTransactionStore} from "./authority";
import {calendarApprovalValidator} from "@/lib/platform/integrations/manual-calendar-preview";

// Deliberately unregistered synthetic pilot: no credentials discovery, default
// fetch, real calendar route or scheduler. The caller must separately admit a
// dedicated synthetic calendar and explicitly supply its test transport.
type Policy={calendarId:string;ownerEmail:string;calendarSummary:string};
type Transport={policy:Policy;accessToken:string;fetchImpl:typeof fetch};
export type ManagedCalendarPolicy=Policy&{orgId:string;legalEntityId:"emoro"|"emporo";marker:string};
export type ManagedCalendarTransport={policy:ManagedCalendarPolicy;accessToken:string;fetchImpl:typeof fetch};

type Request={store:WorkflowTransactionStore;scope:CaseIdentity;visitId:string;intentId:string;claimRef:string};
type Fresh=Request&{authorityRevision:number;visitRevision:number;resolveAdmission:()=>Promise<CalendarAdmission>};
type Obj=Record<string,unknown>;
const fail=()=>Error("Calendar pilot refused ownership, slot or transport.");
const str=(x:unknown):x is string=>typeof x==="string"&&x.length>0;
const obj=(x:unknown):x is Obj=>!!x&&typeof x==="object"&&!Array.isArray(x);
const sha=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const eventId=/^[0-9a-f]{64}$/;
const syntheticCalendarDescription="One-time synthetic integration validation; no customers";
const secondaryCalendarId=/^[a-z0-9_.-]{1,220}@group\.calendar\.google\.com$/i;
export function privateSyntheticCalendarMetadata(value:unknown,policy:Policy):boolean{
 return secondaryCalendarId.test(policy.calendarId)&&obj(value)&&value.id===policy.calendarId&&value.summary===policy.calendarSummary&&
   str(policy.calendarSummary)&&policy.calendarSummary.startsWith("ORO synthetic ")&&value.description===syntheticCalendarDescription&&value.dataOwner===policy.ownerEmail&&policy.ownerEmail!==policy.calendarId&&value.primary!==true&&value.deleted!==true;
}
export function privateManagedCalendarMetadata(value:unknown,policy:ManagedCalendarPolicy):boolean{
 return secondaryCalendarId.test(policy.calendarId)&&obj(value)&&value.id===policy.calendarId&&value.summary===policy.calendarSummary&&
   /^ORO (Emoro|Emporo) Visits$/.test(policy.calendarSummary)&&policy.calendarSummary===(policy.legalEntityId==="emoro"?"ORO Emoro Visits":"ORO Emporo Visits")&&
   /^[a-f0-9]{64}$/.test(policy.marker)&&value.description==="ORO managed calendar v1:"+policy.marker&&value.dataOwner===policy.ownerEmail&&policy.ownerEmail!==policy.calendarId&&value.primary!==true&&value.deleted!==true;
}
export function ownerOnlySyntheticCalendarAcl(value:unknown,ownerEmail:string,calendarId:string):boolean{
 if(!secondaryCalendarId.test(calendarId)||ownerEmail===calendarId||!obj(value)||value.nextPageToken||
    !Array.isArray(value.items)||value.items.length<1||value.items.length>3)return false;
 let ownerCount=0,calendarSelfCount=0,publicDenials=0;
 for(const a of value.items){
  if(!obj(a)||!obj(a.scope))return false;
  if(a.role==="owner"&&a.scope.type==="user"&&a.scope.value===ownerEmail&&a.id==="user:"+ownerEmail){ownerCount++;continue;}
  // A real app-created secondary calendar may include an internal ACL principal
  // equal to its own exact calendar ID. This is not a second human or app owner.
  // Only this precise ID and canonical rule identity can be admitted, and the
  // independently read Calendar dataOwner must already match the pinned human.
  if(a.role==="owner"&&a.scope.type==="user"&&a.scope.value===calendarId&&a.id==="user:"+calendarId){calendarSelfCount++;continue;}
  // Explicit no-access public rule is non-granting, not a positive ACL.
  if(a.role==="none"&&a.scope.type==="default"&&a.scope.value===undefined&&a.id==="default"){publicDenials++;continue;}
  return false;
 }
 return ownerCount===1&&calendarSelfCount<=1&&publicDenials<=1;
}
const marker=(p:CalendarDispatchPlan,managed=false)=>({oroGeneration:p.generationId,oroPlan:calendarDispatchDigest(p),oroCase:sha([p.orgId,p.legalEntityId,p.jobId,p.visitId]),oroProjection:managed?"melbourne-60m-managed-v1":"melbourne-60m-v1"});
function slot(p:CalendarDispatchPlan){
 if(!p.slot)throw fail();
 const s=projectCalendarSlot(p.slot);
 if(s.kind==="review")throw fail();
 return {start:s.start,end:s.end};
}
function display(p:CalendarDispatchPlan,managed:boolean){
 if(!managed){if(p.presentation!==undefined)throw fail();return {summary:"ORO synthetic visit"};}
 if(!validCalendarPresentation(p.presentation)||!/^[a-f0-9]{32}$/.test(p.jobId)||!["emoro","emporo"].includes(p.legalEntityId))throw fail();
 const name=p.legalEntityId==="emoro"?"Emoro":"Emporo";
 return {summary:`${name} Site Visit: ${p.presentation.address}`,location:p.presentation.address,description:`Open ORO job: https://orosvc.com/jobs/job/${p.jobId}?business=${p.legalEntityId}`};
}
function payload(p:CalendarDispatchPlan,managed:boolean){
 return {id:p.eventId,...display(p,managed),...slot(p),visibility:"private",transparency:"opaque",reminders:{useDefault:false,overrides:[]},extendedProperties:{private:marker(p,managed)}};
}
function exactPoint(a:unknown,b:unknown):boolean{
 if(!obj(a)||!obj(b))return false;
 if("date" in b)return a.date===b.date&&!a.dateTime;
 return str(a.dateTime)&&str(b.dateTime)&&Number.isFinite(Date.parse(a.dateTime))&&Date.parse(a.dateTime)===Date.parse(b.dateTime)&&a.timeZone===b.timeZone&&!a.date;
}
// Google documents transparency as optional, with opaque (busy) as the default.
function matches(e:unknown,p:CalendarDispatchPlan,owner:string,managed:boolean):e is Obj{
 const content=display(p,managed);
 if(!obj(e)||e.id!==p.eventId||e.status!=="confirmed"||e.summary!==content.summary||e.visibility!=="private"||
    e.eventType!=="default"||!obj(e.organizer)||e.organizer.self!==true||e.organizer.email!==owner||
    e.recurringEventId||e.recurrence||e.attendeesOmitted||e.conferenceData||e.hangoutLink||e.attachments||(managed?(e.description!==content.description||e.location!==content.location):(!!e.description||!!e.location))||(e.transparency!==undefined&&e.transparency!=="opaque")||e.colorId||
    (e.attendees!==undefined&&(!Array.isArray(e.attendees)||e.attendees.length!==0))||
    !obj(e.reminders)||e.reminders.useDefault!==false||
    (e.reminders.overrides!==undefined&&(!Array.isArray(e.reminders.overrides)||e.reminders.overrides.length!==0))||
    !obj(e.extendedProperties)||!obj(e.extendedProperties.private)||e.extendedProperties.shared!==undefined)return false;
 const expected=marker(p,managed),actual=e.extendedProperties.private;
 if(Object.keys(actual).length!==Object.keys(expected).length||!Object.entries(expected).every(([k,v])=>actual[k]===v))return false;
 const s=slot(p);
 return exactPoint(e.start,s.start)&&exactPoint(e.end,s.end);
}
async function jsonBounded(res:Response):Promise<unknown>{
 if(!/^application\/json(?:;|$)/i.test(res.headers.get("content-type")??""))throw fail();
 const reader=res.body?.getReader();if(!reader)throw fail();
 const chunks:Uint8Array[]=[];let n=0;
 try {for(;;){const x=await reader.read();if(x.done)break;n+=x.value.byteLength;if(n>65536){await reader.cancel();throw fail();}chunks.push(x.value);}}
 finally{reader.releaseLock();}
 return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));
}
function client(t:Transport|ManagedCalendarTransport,managed=false){
 const p=Object.freeze({...t.policy}),token=t.accessToken,fetcher=t.fetchImpl;
 const managedPolicy=managed?p as ManagedCalendarPolicy:null;
 if(!secondaryCalendarId.test(p.calendarId)||p.calendarId.toLowerCase()==="primary"||
 !/^[A-Za-z0-9_.+@-]{1,256}$/.test(p.ownerEmail)||!p.ownerEmail.includes("@")||p.calendarId.toLowerCase()===p.ownerEmail.toLowerCase()||(!managed&&!p.calendarSummary.startsWith("ORO synthetic ")||managed&&(!managedPolicy||!/^ORO (Emoro|Emporo) Visits$/.test(p.calendarSummary)||!/^[a-f0-9]{64}$/.test(managedPolicy.marker)))||
 !str(token)||/[\x00-\x20\x7f]/.test(token)||typeof fetcher!=="function")throw fail();
 const cal=encodeURIComponent(p.calendarId),base="/calendar/v3/calendars/"+cal;
 let mutated=false;
 const request=async(method:string,path:string,body?:Obj,etag?:string)=>{
  const url=new URL("https://www.googleapis.com"+path);
  const headers=new Headers({Authorization:"Bearer "+token,Accept:"application/json"});
  if(body)headers.set("Content-Type","application/json");
  if(etag)headers.set("If-Match",etag);
  if(method!=="GET"){if(mutated)throw fail();mutated=true;}
  const r=await fetcher(url,{method,headers,body:body?JSON.stringify(body):undefined,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000)});
  if(r.redirected||r.type==="opaqueredirect")throw fail();
  if(!r.ok||r.status===204){await r.body?.cancel().catch(()=>undefined);return {status:r.status,data:null};}
  return {status:r.status,data:await jsonBounded(r)};
 };
 const admit=async()=>{
  // Exact Calendar metadata and positive owner-only ACL prove admission without
  // a broad calendarList permission. No fallback to a primary calendar.
  const c=await request("GET",base);
  if(c.status!==200||!(managedPolicy?privateManagedCalendarMetadata(c.data,managedPolicy):privateSyntheticCalendarMetadata(c.data,p)))throw fail();
  const acl=await request("GET",base+"/acl?maxResults=250");
  if(acl.status!==200||!ownerOnlySyntheticCalendarAcl(acl.data,p.ownerEmail,p.calendarId))throw fail();
 };
 const read=(id:string)=>{if(!eventId.test(id))throw fail();return request("GET",base+"/events/"+id);};
 const mutate=async(r:CalendarDispatchReservation)=>{
  const x=r.plan;
  validate(x);
  if(r.planSha256!==calendarDispatchDigest(x))throw fail();
  if(x.operation==="none")return false;
  if(!x.eventId||!eventId.test(x.eventId)||x.eventId!==x.generationId)throw fail();
  await admit();
  const previous=await read(x.eventId);
  if(x.operation==="insert"){
   if(previous.status!==404)throw fail();
   await request("POST",base+"/events?sendUpdates=none",payload(x,managed));
   return false;
  }
  const old=r.previousPlan;
  if(!old||old.intentId!==x.previousIntentId||old.eventId!==x.eventId||old.generationId!==x.generationId||
     old.calendarId!==x.calendarId||old.visitId!==x.visitId||old.orgId!==x.orgId||old.legalEntityId!==x.legalEntityId||old.jobId!==x.jobId||
     old.visitRevision>=x.visitRevision||previous.status!==200||!matches(previous.data,old,p.calendarId,managed)||!str(previous.data.etag)||
     !/^"[^"\r\n]{1,240}"$/.test(previous.data.etag))throw fail();
  if(x.operation==="update"){
   await request("PUT",base+"/events/"+x.eventId+"?sendUpdates=none",payload(x,managed),previous.data.etag);
   return false;
  }
  if(x.operation!=="delete")throw fail();
  const del=await request("DELETE",base+"/events/"+x.eventId+"?sendUpdates=none",undefined,previous.data.etag);
  return del.status===204;
 };
 const verify=async(r:CalendarDispatchReservation,deleted=false)=>{
  const x=r.plan;
  validate(x);
  if(r.planSha256!==calendarDispatchDigest(x))throw fail();
  if(x.operation==="none")return true;
  await admit();
  if(!x.eventId)throw fail();
  const e=await read(x.eventId);
  if(x.operation==="delete")return (e.status===200&&obj(e.data)&&e.data.id===x.eventId&&e.data.status==="cancelled")||(deleted&&e.status===404);
  return e.status===200&&matches(e.data,x,p.calendarId,managed);
 };
 const validate=(x:CalendarDispatchPlan)=>{
  if(x.calendarId!==p.calendarId||managedPolicy&&(x.orgId!==managedPolicy.orgId||x.legalEntityId!==managedPolicy.legalEntityId))throw fail();
  display(x,managed);
  if(x.operation==="insert"||x.operation==="update")slot(x);
 };
 return {mutate,verify,validate,admit};
}
async function observe(q:Request,r:CalendarDispatchReservation,c:ReturnType<typeof client>,deleted=false){
 let verified=false;
 try{verified=await c.verify(r,deleted);}catch{/* inaccessible, changed or ambiguous remains held */}
 const {plan:p}=r;
 return recordCalendarEvidenceInTransaction(q.store,q.scope,q.claimRef,{
  intentId:p.intentId,visitId:p.visitId,visitRevision:p.visitRevision,...(verified?{state:"confirmed" as const,evidenceRef:"pilot-"+r.planSha256,...(p.operation==="insert"||p.operation==="update"?{providerEventId:p.eventId!}:{})}:{state:"uncertain" as const})
 });
}
/** Only a newly reserved claim can reach mutation. Once reserved, even a lost
 * response goes through readback; re-invocation cannot reserve the same claim. */
export async function dispatchCalendarPilot(q:Fresh,t:Transport){
 const c=client(t);
 await c.admit();
 const r=await reserveCalendarDispatchInTransaction(q.store,q.scope,q.visitId,q.intentId,q.authorityRevision,q.visitRevision,q.claimRef,q.resolveAdmission,c.validate);
 let deleted=false;
 try{deleted=await c.mutate(r);}catch{/* no automatic retry */}
 return observe(q,r,c,deleted);
}
/** Recovery never exposes a mutation capability. A lost delete + 404 is
 * intentionally left uncertain; a concrete matching cancelled event may prove it. */
export async function recoverCalendarPilot(q:Request,t:Transport){
 const c=client(t);
 const r=await readCalendarDispatchReservation(q.store,q.scope,q.visitId,q.intentId,q.claimRef);
 return observe(q,r,c);
}

/** Deliberate separate managed path. No route or default credentials. An exact
 * server-issued approval for the preview is required before any provider read,
 * and revalidated against freshly locked data before durable reserve. */
export async function dispatchManagedCalendar(q:Fresh&{previewPlan:CalendarDispatchPlan;actor:string;approvedCandidateSha256:string;token:string;approvalSecret:string;now?:()=>number},t:ManagedCalendarTransport){
 const guard=calendarApprovalValidator({actor:q.actor,scope:q.scope,authorityRevision:q.authorityRevision,approvedCandidateSha256:q.approvedCandidateSha256,token:q.token,secret:q.approvalSecret,now:q.now});
 if(q.previewPlan.visitId!==q.visitId||q.previewPlan.intentId!==q.intentId||q.previewPlan.visitRevision!==q.visitRevision)throw fail();
 guard(q.previewPlan);
 const c=client(t,true);c.validate(q.previewPlan);await c.admit();
 const r=await reserveCalendarDispatchInTransaction(q.store,q.scope,q.visitId,q.intentId,q.authorityRevision,q.visitRevision,q.claimRef,q.resolveAdmission,plan=>{c.validate(plan);guard(plan);});
 let deleted=false;try{deleted=await c.mutate(r);}catch{/* readback only */}
 return observe(q,r,c,deleted);
}
/** Separate exact approval for recovery, never mutation. */
export async function recoverManagedCalendar(q:Request&{authorityRevision:number;actor:string;approvedCandidateSha256:string;token:string;approvalSecret:string;now?:()=>number},t:ManagedCalendarTransport){
 const r=await readCalendarDispatchReservation(q.store,q.scope,q.visitId,q.intentId,q.claimRef,q.authorityRevision);
 calendarApprovalValidator({actor:q.actor,scope:q.scope,authorityRevision:q.authorityRevision,approvedCandidateSha256:q.approvedCandidateSha256,token:q.token,secret:q.approvalSecret,action:"recover",now:q.now})(r.plan);
 const c=client(t,true);c.validate(r.plan);return observe(q,r,c);
}
