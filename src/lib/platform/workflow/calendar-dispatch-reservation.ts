import {calendarDispatchDigest,planCalendarDispatch,type CalendarAdmission,type CalendarDispatchPlan} from "./calendar-dispatch-plan";
import {checkedCase,sameCase,type CaseIdentity} from "./work-scope";
import {requireOperationalWriter,requireTrustedVisitIntents,type WorkflowTransactionStore} from "./authority";

export type CalendarDispatchReservation={claimRef:string;plan:CalendarDispatchPlan;planSha256:string;previousPlan?:CalendarDispatchPlan};
const failed=()=>Error("Calendar dispatch reservation denied.");
/** Isolated candidate, no active worker. Admission must be resolved by a trusted
 * server under the canonical scope lock, not by caller-supplied request data.
 * The injected admission resolver is deliberately mandatory and has no default. */
export async function reserveCalendarDispatchInTransaction(
 store:WorkflowTransactionStore,scope:CaseIdentity,visitId:string,intentId:string,
 expectedAuthorityRevision:number,expectedVisitRevision:number,claimRef:string,
 resolveAdmission:()=>Promise<CalendarAdmission>,
 validatePlan?:(plan:CalendarDispatchPlan)=>void
):Promise<CalendarDispatchReservation>{
 if(typeof claimRef!=="string"||!/^[A-Za-z0-9_.:@-]{1,256}$/.test(claimRef))throw failed();
 return store.withLockedCase(scope,async tx=>{
  requireOperationalWriter(scope,tx.authority,"central",expectedAuthorityRevision);
  checkedCase(tx.facts,scope);
  const visit=tx.facts.visits.find(v=>v.id===visitId);
  if(!visit||visit.revision!==expectedVisitRevision||!tx.readCalendarDispatchRecords||!tx.reserveCalendarDispatch||!tx.verifyNewCalendarVisit||!await tx.verifyNewCalendarVisit(visitId))throw failed();
  const records=await tx.readCalendarDispatchRecords(visitId);
  const plan=planCalendarDispatch(scope,visit,await resolveAdmission(),records);
  if(plan.intentId!==intentId)throw failed();
  validatePlan?.(plan);
  const current=records.find(r=>r.intent.intentId===intentId)?.intent;
  if(!current||current.state!=="pending")throw failed();
  const planSha256=calendarDispatchDigest(plan);
  if(await tx.reserveCalendarDispatch(current,claimRef,plan,planSha256)!==1)throw failed();
  const previousPlan=records.find(r=>r.intent.intentId===plan.previousIntentId)?.plan;
  return {claimRef,plan,planSha256,...(previousPlan?{previousPlan}:{})};
 });
}
/** Load only an existing exact claim in active/held state for read-only
 * reconciliation. It deliberately cannot reserve or initiate a mutation. */
export async function readCalendarDispatchReservation(
 store:WorkflowTransactionStore,scope:CaseIdentity,visitId:string,intentId:string,claimRef:string,expectedAuthorityRevision?:number
):Promise<CalendarDispatchReservation>{
 return store.withLockedCase(scope,async tx=>{
  if(tx.authority.kind!=="verified"||!sameCase(scope,tx.authority.authority)||
    !["active","hold"].includes(tx.authority.authority.phase)||expectedAuthorityRevision!==undefined&&tx.authority.authority.revision!==expectedAuthorityRevision||!tx.readCalendarDispatchRecords)throw failed();
  checkedCase(tx.facts,scope);
  const visit=tx.facts.visits.find(v=>v.id===visitId);
  const records=await tx.readCalendarDispatchRecords(visitId);
  requireTrustedVisitIntents(scope,visitId,records.map(r=>r.intent));
  const row=records.find(r=>r.intent.intentId===intentId);
  if(!visit||!row||!sameCase(scope,row.intent)||!row.plan||!sameCase(scope,row.plan)||
   row.intent.visitRevision>visit.revision||row.intent.visitRevision!==Math.max(...records.map(r=>r.intent.visitRevision))||
   row.intent.claimRef!==claimRef||!["claimed","uncertain","confirmed"].includes(row.intent.state)||
   row.plan.intentId!==intentId||row.plan.visitId!==visitId||row.plan.visitRevision!==row.intent.visitRevision||
   row.planSha256!==calendarDispatchDigest(row.plan))throw failed();
  const previous=row.plan.previousIntentId?records.find(r=>r.intent.intentId===row.plan!.previousIntentId):undefined;
  if(row.plan.previousIntentId&&(!previous?.plan||previous.intent.state!=="confirmed"||previous.planSha256!==calendarDispatchDigest(previous.plan)||!sameCase(scope,previous.plan)||previous.plan.calendarId!==row.plan.calendarId||previous.plan.visitId!==visitId))throw failed();
  return {claimRef,plan:row.plan,planSha256:row.planSha256,...(previous?.plan?{previousPlan:previous.plan}:{})};
 });
}
