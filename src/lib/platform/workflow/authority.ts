import {createHash} from "node:crypto";
import type {CalendarDispatchPlan,CalendarDispatchRecord} from "./calendar-dispatch-plan";
import {sameCase,checkedCase,editVisitFacts,type CaseFacts,type CaseIdentity,type VisitChange} from "./work-scope";
export type WorkflowAuthority = CaseIdentity & {phase:"legacy"|"prepared"|"active"|"hold";revision:number};
export type AuthorityRead = {kind:"verified";authority:WorkflowAuthority}|{kind:"unavailable"|"ambiguous"};
export type OperationalWriter = "legacy_booking"|"legacy_import"|"legacy_calendar"|"legacy_depart"|"legacy_leave"|"legacy_card"|"legacy_copy"|"central";
/** Durable authority must be read from trusted source, including canonical aliases.
 * No flag-only permission or fallback on a failed/ambiguous lookup. */
export function requireOperationalWriter(scope:CaseIdentity,read:AuthorityRead,writer:OperationalWriter,expectedRevision?:number):WorkflowAuthority {
 if(read.kind!=="verified"||!sameCase(scope,read.authority))throw Error("Workflow identity or authority is unverified.");
 const a=read.authority;
 if(!Number.isSafeInteger(a.revision)||a.revision<0)throw Error("Authority revision is invalid.");
 if(writer==="central"){
  if(a.phase!=="active"||expectedRevision!==a.revision)throw Error("New workflow writer is not admitted at this revision.");
 }else if(a.phase!=="legacy")throw Error("Legacy workflow writer is fenced.");
 return a;
}
export function transitionAuthority(a:WorkflowAuthority,to:WorkflowAuthority["phase"],expectedRevision:number):WorkflowAuthority{
 const permitted=a.phase==="legacy"&&to==="prepared"||a.phase==="prepared"&&(to==="active"||to==="hold")||a.phase==="active"&&to==="hold"||a.phase==="hold"&&to==="prepared";
 if(!permitted||a.revision!==expectedRevision)throw Error("Invalid workflow authority transition; cannot restore legacy writes after prepare.");
 return {...a,phase:to,revision:a.revision+1};
}
/** Caller actor is obtained from verified server session, never from command JSON. */
export type WorkflowActor={actorId:string;scope:CaseIdentity;canEditVisit:boolean};
export type VisitCommand={intentId:string;expectedAuthorityRevision:number;expectedCaseRevision:number;change:VisitChange};
export type WorkflowReceipt=CaseIdentity&{intentId:string;fingerprint:string;caseRevision:number;visitId:string};
export type CalendarIntent=CaseIdentity&{intentId:string;visitId:string;visitRevision:number;action:"reconcile_slot"|"remove_slot";state:"pending"|"claimed"|"uncertain"|"confirmed";claimRef?:string;evidenceRef?:string;providerEventId?:string};
export type LockedWorkflowTransaction={
 authority:AuthorityRead;facts:CaseFacts;
 receipt:(intentId:string)=>Promise<WorkflowReceipt|null>;
 calendarIntentsForVisit:(visitId:string)=>Promise<CalendarIntent[]>;
 /** Conditional pending -> claimed. Returns the number of rows updated. */
 claimPendingCalendarIntent:(intentId:string,visitId:string,visitRevision:number,claimRef:string)=>Promise<number>;
 /** Available only under a separately admitted evidence schema. */
 readCalendarEvidence?:(intentId:string,visitId:string,visitRevision:number)=>Promise<CalendarIntent|null>;
 writeCalendarEvidence?:(current:CalendarIntent,next:CalendarIntent)=>Promise<number>;
 /** Isolated 083 descriptor admission; no default provider or calendar. */
 readCalendarDispatchRecords?:(visitId:string)=>Promise<CalendarDispatchRecord[]>;
 verifyNewCalendarVisit?:(visitId:string)=>Promise<boolean>;
 reserveCalendarDispatch?:(intent:CalendarIntent,claimRef:string,plan:CalendarDispatchPlan,sha256:string)=>Promise<number>;
 save:(next:CaseFacts,receipt:WorkflowReceipt,calendar:CalendarIntent|null)=>Promise<void>;
};
export type WorkflowTransactionStore={withLockedCase:<T>(scope:CaseIdentity,fn:(tx:LockedWorkflowTransaction)=>Promise<T>)=>Promise<T>};
function stable(v:unknown):unknown{
 if(Array.isArray(v))return v.map(stable);
 if(v&&typeof v==="object")return Object.fromEntries(Object.entries(v as Record<string,unknown>).filter(([,x])=>x!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,stable(x)]));
 return v;
}
function fingerprint(actor:WorkflowActor,cmd:VisitCommand):string{
 return createHash("sha256").update(JSON.stringify(stable({scope:actor.scope,actor:actor.actorId,command:cmd}))).digest("hex");
}
/** All mutations, receipts and provider-intent reservations occur inside the
 * SAME connection-bound transaction. The command does not call providers. */
export async function executeVisitCommand(store:WorkflowTransactionStore,actor:WorkflowActor,cmd:VisitCommand):Promise<WorkflowReceipt>{
 if(!actor.canEditVisit||!actor.actorId.trim()||!/^[a-zA-Z0-9_-]{1,128}$/.test(cmd.intentId))throw Error("Visit command is not authorised.");
 const scope=actor.scope,hash=fingerprint(actor,cmd);
 return store.withLockedCase(scope,async tx=>{
  requireOperationalWriter(scope,tx.authority,"central",cmd.expectedAuthorityRevision);
  checkedCase(tx.facts,scope);
  const old=await tx.receipt(cmd.intentId);
  if(old){
   if(!sameCase(old,scope)||old.fingerprint!==hash)throw Error("Command intent was already used for different data or actor.");
   return old;
  }
  let priorIntents:CalendarIntent[]=[];
  if(cmd.change.kind==="reschedule"||cmd.change.kind==="cancel"||cmd.change.kind==="record_access"||cmd.change.kind==="record_no_access"||cmd.change.kind==="depart"||cmd.change.kind==="arrive"||cmd.change.kind==="complete"){
   priorIntents=await tx.calendarIntentsForVisit(cmd.change.visitId);
   if(priorIntents.some(i=>!sameCase(i,scope)||i.visitId!==cmd.change.visitId||i.state==="claimed"||i.state==="uncertain"||cmd.change.kind==="record_access"&&i.state==="pending"))
    throw Error("Calendar operation requires reconciliation before changing this visit.");
  }
  const next=editVisitFacts(tx.facts,scope,cmd.expectedCaseRevision,cmd.change);
  const visit=next.visits.find(v=>v.id===cmd.change.visitId);
  if(!visit)throw Error("Command did not affect a verified visit.");
  const receipt={...scope,intentId:cmd.intentId,fingerprint:hash,caseRevision:next.revision,visitId:visit.id};
  // An undated/proposed appointment is not a confirmed schedule, but an old
  // booked slot being revised/cancelled must reconcile its existing projection.
  const previous=tx.facts.visits.find(v=>v.id===visit.id);
  // A pending earlier calendar operation becomes stale after a new visit
  // revision. Carry reconciliation forward so a booked -> proposed -> cancelled
  // sequence cannot strand the old event. A claimed/uncertain one was held above.
  // Visit revision advances on every visit edit, including attendance.
  // Calendar revision advances only when the appointment itself changes:
  // book/reschedule, cancel, or no-access that retires a booked slot.
  // Depart, arrive and complete keep the existing calendar revision so a
  // pending booking intent stays claimable and is not duplicated.
  const progressOnly=cmd.change.kind==="depart"||cmd.change.kind==="arrive"||cmd.change.kind==="complete";
  const retiredBooking=cmd.change.kind==="record_no_access"||cmd.change.kind==="cancel";
  const needsReconcile=previous?.status==="booked"||priorIntents.some(i=>i.state==="pending")
   ||retiredBooking&&(Boolean(previous?.history.some(h=>h.status==="booked"))||priorIntents.some(i=>i.action==="reconcile_slot"));
  const calendar:CalendarIntent|null=cmd.change.kind==="add"||cmd.change.kind==="record_access"||progressOnly?null:
   visit.status!=="booked"&&!needsReconcile?null:
   {...scope,intentId:cmd.intentId,visitId:visit.id,visitRevision:visit.revision,action:visit.status==="booked"?"reconcile_slot":"remove_slot",state:"pending"};
  await tx.save(next,receipt,calendar);
  return receipt;
 });
}
/** Call only with evidence from the specific reserved intent, never from mere
 * address/time match. An uncertain result is review-only, not retryable. */
export function reconcileCalendarIntent(intent:CalendarIntent,scope:CaseIdentity,observed:{
 intentId:string;visitId:string;visitRevision:number;state:"uncertain"|"confirmed";evidenceRef?:string;providerEventId?:string;
}):CalendarIntent{
 if(!sameCase(intent,scope)||observed.intentId!==intent.intentId||observed.visitId!==intent.visitId||observed.visitRevision!==intent.visitRevision)throw Error("Provider evidence does not match this visit intent.");
 if(intent.state==="pending")throw Error("Unclaimed provider intent cannot be resolved.");
 if(intent.state==="confirmed"){
  if(observed.state==="confirmed"&&observed.evidenceRef===intent.evidenceRef&&observed.providerEventId===intent.providerEventId)return intent;
  throw Error("Confirmed provider evidence cannot be overwritten.");
 }
 if(observed.state==="confirmed"&&(!observed.evidenceRef?.trim()||intent.action==="reconcile_slot"&&!observed.providerEventId?.trim()))throw Error("Confirm exact provider evidence before resolving the intent.");
 return {...intent,state:observed.state,...(observed.state==="confirmed"?{evidenceRef:observed.evidenceRef,providerEventId:observed.providerEventId}:{})};
}
/** Worker must claim in the same durable lock before any provider request.
 * If worker disappears, a claimed intent is held for reconciliation, not
 * automatically claimed again. This is a contract, not an active worker. */
/** Latest calendar revision is the newest intent for the visit. Attendance
 * may raise the visit revision above that value without creating a new intent. */
export function calendarRevisionForVisit(intents:readonly CalendarIntent[],visitId:string):number|null{
 const rows=intents.filter(i=>i.visitId===visitId);
 return rows.length?Math.max(...rows.map(i=>i.visitRevision)):null;
}
function sameIntent(a:CalendarIntent,b:CalendarIntent):boolean{
 return sameCase(a,b)&&a.intentId===b.intentId&&a.visitId===b.visitId&&a.visitRevision===b.visitRevision&&a.action===b.action&&a.state===b.state;
}
/** The list must be the complete visit intent set loaded in the same locked
 * transaction. A missing, empty, mixed-scope or duplicated list fails closed. */
export function requireTrustedVisitIntents(scope:CaseIdentity,visitId:string,visitIntents:readonly CalendarIntent[]|undefined):readonly CalendarIntent[]{
 if(!Array.isArray(visitIntents)||visitIntents.length===0)throw Error("Provider intent cannot be claimed.");
 const seenIds=new Set<string>(),seenRevisions=new Set<number>();
 for(const row of visitIntents){
  if(!sameCase(row,scope)||row.visitId!==visitId||!row.intentId||!Number.isSafeInteger(row.visitRevision)||row.visitRevision<0)
   throw Error("Provider intent cannot be claimed.");
  if(seenIds.has(row.intentId)||seenRevisions.has(row.visitRevision))throw Error("Provider intent cannot be claimed.");
  seenIds.add(row.intentId);seenRevisions.add(row.visitRevision);
 }
 return visitIntents;
}
export function claimCalendarIntent(intent:CalendarIntent,scope:CaseIdentity,currentVisitRevision:number,claimRef:string,visitIntents:readonly CalendarIntent[]):CalendarIntent{
 const trusted=requireTrustedVisitIntents(scope,intent.visitId,visitIntents);
 const present=trusted.filter(row=>sameIntent(row,intent));
 const calendarRevision=calendarRevisionForVisit(trusted,intent.visitId);
 const latest=trusted.filter(row=>row.visitRevision===calendarRevision);
 if(!sameCase(intent,scope)||intent.state!=="pending"||!claimRef.trim()||present.length!==1||latest.length!==1||calendarRevision===null||intent.visitRevision!==calendarRevision||intent.visitRevision>currentVisitRevision)
  throw Error("Provider intent cannot be claimed.");
 return {...intent,state:"claimed",claimRef};
}
/** Claim only from the intent list read under the same case lock, then persist
 * pending -> claimed with a conditional update. A second or concurrent claim
 * must affect zero rows and be rejected. */
export async function claimCalendarIntentInTransaction(store:WorkflowTransactionStore,scope:CaseIdentity,intent:CalendarIntent,currentVisitRevision:number,claimRef:string):Promise<CalendarIntent>{
 return store.withLockedCase(scope,async tx=>{
  // A holding/prepared case must never start a provider action, even when
  // it still contains a previously pending and otherwise valid intent.
  if(tx.authority.kind!=="verified"||!sameCase(tx.authority.authority,scope)||tx.authority.authority.phase!=="active"||!Number.isSafeInteger(tx.authority.authority.revision)||tx.authority.authority.revision<0)
   throw Error("Provider intent cannot be claimed.");
  checkedCase(tx.facts,scope);
  const visit=tx.facts.visits.find(v=>v.id===intent.visitId);
  if(!visit||visit.revision!==currentVisitRevision)throw Error("Provider intent cannot be claimed.");
  const visitIntents=await tx.calendarIntentsForVisit(intent.visitId);
  const claimed=claimCalendarIntent(intent,scope,visit.revision,claimRef,visitIntents);
  const updated=await tx.claimPendingCalendarIntent(intent.intentId,intent.visitId,intent.visitRevision,claimRef);
  if(updated!==1)throw Error("Provider intent cannot be claimed.");
  return claimed;
 });
}
export function calendarRetryAllowed(intent:CalendarIntent,scope:CaseIdentity):boolean{return sameCase(intent,scope)&&intent.state==="pending";}
