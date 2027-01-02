import {createHash} from "node:crypto";
import {calendarRevisionForVisit,requireTrustedVisitIntents,type CalendarIntent} from "./authority";
import {sameCase,type CaseIdentity,type WorkVisit} from "./work-scope";
import {normaliseBookTime} from "@/lib/job-status/book-slot";

/** Pure planning candidate. No provider, database, route or production admission.
 * Admission must eventually be verified from trusted locked scope/legacy ownership,
 * never a browser-provided boolean. Historical visits remain review-only. */
/** Managed runtime obtains the job address from an authorized server row; never from the browser. */
export type CalendarPresentation=Readonly<{address:string}>;
export type CalendarAdmission=CaseIdentity&{visitId:string;calendarId:string;ownership:"new_managed"|"historical_review";presentation?:CalendarPresentation};
export type CalendarDispatchPlan=CaseIdentity&{
 visitId:string;intentId:string;visitRevision:number;calendarId:string;
 operation:"insert"|"update"|"delete"|"none";
 generationId:string|null;eventId:string|null;
 previousIntentId:string|null;
 slot:{date:string;time:string;timeZone:"Australia/Melbourne"}|null;
 presentation?:CalendarPresentation;
};
export type CalendarDispatchRecord={intent:CalendarIntent;plan?:CalendarDispatchPlan;planSha256?:string};
const valid=(s:unknown,max=256):s is string=>typeof s==="string"&&s.length>0&&s.length<=max&&/^[A-Za-z0-9_.:@-]+$/.test(s);
const md=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const err=()=>Error("Calendar dispatch requires exact current ownership and history.");
export function validCalendarPresentation(v:unknown):v is CalendarPresentation{
 if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==1)return false;
 const a=(v as {address?:unknown}).address;
 return typeof a==="string"&&a.length>=1&&a.length<=220&&a===a.trim()&&!/[\x00-\x1f\x7f\u2028\u2029]/.test(a);
}
const exactPlan=(a:CaseIdentity,plan:CalendarDispatchPlan,intent:CalendarIntent,calendarId:string)=>
 sameCase(a,plan)&&plan.visitId===intent.visitId&&plan.intentId===intent.intentId&&plan.visitRevision===intent.visitRevision&&plan.calendarId===calendarId;
export function calendarDispatchDigest(plan:CalendarDispatchPlan):string{
 // Explicit tuple eliminates object-key-order differences in a persisted JSONB read.
 const base=[plan.orgId,plan.legalEntityId,plan.jobId,plan.visitId,plan.intentId,plan.visitRevision,plan.calendarId,plan.operation,plan.generationId,plan.eventId,plan.previousIntentId,plan.slot?[plan.slot.date,plan.slot.time,plan.slot.timeZone]:null];
 if(plan.presentation===undefined)return md(base); // unchanged historic synthetic digest
 if(!validCalendarPresentation(plan.presentation))throw err();
 return md([...base,"managed-presentation-v1",plan.presentation.address]);
}
function createGeneration(scope:CaseIdentity,visitId:string,calendarId:string,intentId:string,revision:number):string{
 // Hex is a subset of the Google Calendar base32hex event-ID alphabet.
 // A distinct booking generation after removal cannot reuse a tombstoned ID.
 return md(["oro-calendar-v1",scope.orgId,scope.legalEntityId,scope.jobId,visitId,calendarId,intentId,revision]);
}
function slotFor(visit:WorkVisit):NonNullable<CalendarDispatchPlan["slot"]>{
 const date=visit.date,time=visit.time??"";
 if(!date||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||
  new Date(date+"T00:00:00Z").toISOString().slice(0,10)!==date||normaliseBookTime(time)!==time)throw err();
 return {date,time,timeZone:"Australia/Melbourne"};
}
/** Derive the next exact provider identity from COMPLETE locked history.
 * A pending stale operation has never made a provider call. A held operation
 * blocks planning until evidence resolves it. Confirmed history without an
 * immutable matching descriptor is not silently adopted. */
export function planCalendarDispatch(scope:CaseIdentity,visit:WorkVisit,admission:CalendarAdmission,records:readonly CalendarDispatchRecord[]):CalendarDispatchPlan{
 if(!sameCase(scope,visit)||!sameCase(scope,admission)||admission.visitId!==visit.id||admission.ownership!=="new_managed"||
   !valid(admission.calendarId)||admission.calendarId.toLowerCase()==="primary"||!valid(visit.id)||!Number.isSafeInteger(visit.revision)||visit.revision<0)throw err();
 const rows=requireTrustedVisitIntents(scope,visit.id,records.map(r=>r.intent));
 const ordered=[...records].sort((a,b)=>a.intent.visitRevision-b.intent.visitRevision);
 const latest=ordered.at(-1)!;
 if(latest.intent.state!=="pending"||latest.plan||latest.planSha256||
   latest.intent.visitRevision!==calendarRevisionForVisit(rows,visit.id)||latest.intent.visitRevision>visit.revision)throw err();
 let retained:{generationId:string;eventId:string;intentId:string}|null=null;
 let lastCompleted:string|null=null;
 for(const {intent,plan,planSha256} of ordered.slice(0,-1)){
  if(intent.state==="pending"){
   if(plan||planSha256||intent.claimRef||intent.evidenceRef||intent.providerEventId)throw err();
   continue;
  }
  if(intent.state!=="confirmed"||!valid(intent.evidenceRef)||!valid(intent.claimRef)||!plan||
   planSha256!==calendarDispatchDigest(plan)||!exactPlan(scope,plan,intent,admission.calendarId)||plan.previousIntentId!==lastCompleted)throw err();
  const generation=createGeneration(scope,visit.id,admission.calendarId,intent.intentId,intent.visitRevision);
  if(intent.action==="reconcile_slot"){
   const expectedGeneration:string=retained?.generationId??generation;
   const expectedEvent:string=retained?.eventId??generation;
   if(plan.operation!==(retained?"update":"insert")||plan.generationId!==expectedGeneration||plan.eventId!==expectedEvent||
    intent.providerEventId!==expectedEvent||!plan.slot||plan.slot.timeZone!=="Australia/Melbourne")throw err();
   retained={generationId:expectedGeneration,eventId:expectedEvent,intentId:intent.intentId};
  }else if(intent.action==="remove_slot"){
   if(plan.operation!==(retained?"delete":"none")||plan.generationId!==(retained?.generationId??null)||
     plan.eventId!==(retained?.eventId??null)||plan.slot!==null||intent.providerEventId!==undefined)throw err();
   retained=null;
  }else throw err();
  lastCompleted=intent.intentId;
 }
 const i=latest.intent;
 if(!valid(i.intentId)||i.claimRef||i.evidenceRef||i.providerEventId)throw err();
 if(admission.presentation!==undefined&&!validCalendarPresentation(admission.presentation))throw err();
 const base={...scope,visitId:visit.id,intentId:i.intentId,visitRevision:i.visitRevision,calendarId:admission.calendarId,previousIntentId:lastCompleted,...(admission.presentation?{presentation:{address:admission.presentation.address}}:{})};
 if(i.action==="reconcile_slot"){
  if(!["booked","departed","on_site","complete"].includes(visit.status)||visit.access!=="verified")throw err();
  const generation=retained?.generationId??createGeneration(scope,visit.id,admission.calendarId,i.intentId,i.visitRevision);
  return {...base,operation:retained?"update":"insert",generationId:generation,eventId:retained?.eventId??generation,slot:slotFor(visit)};
 }
 if(i.action!=="remove_slot"||!["proposed","cancelled","no_access"].includes(visit.status))throw err();
 return {...base,operation:retained?"delete":"none",generationId:retained?.generationId??null,eventId:retained?.eventId??null,slot:null};
}
