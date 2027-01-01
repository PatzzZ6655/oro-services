import {createHash} from "node:crypto";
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
  if(cmd.change.kind==="reschedule"||cmd.change.kind==="cancel"||cmd.change.kind==="record_access"){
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
  const needsReconcile=previous?.status==="booked"||priorIntents.some(i=>i.state==="pending");
  const calendar:CalendarIntent|null=cmd.change.kind==="add"||cmd.change.kind==="record_access"?null:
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
export function claimCalendarIntent(intent:CalendarIntent,scope:CaseIdentity,currentVisitRevision:number,claimRef:string):CalendarIntent{
 if(!sameCase(intent,scope)||intent.state!=="pending"||intent.visitRevision!==currentVisitRevision||!claimRef.trim())throw Error("Provider intent cannot be claimed.");
 return {...intent,state:"claimed",claimRef};
}
export function calendarRetryAllowed(intent:CalendarIntent,scope:CaseIdentity):boolean{return sameCase(intent,scope)&&intent.state==="pending";}
