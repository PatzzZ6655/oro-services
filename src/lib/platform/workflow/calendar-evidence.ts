import {reconcileCalendarIntent,requireTrustedVisitIntents,calendarRevisionForVisit,type CalendarIntent,type WorkflowTransactionStore} from "./authority";
import {sameCase,checkedCase,type CaseIdentity} from "./work-scope";

const ref=/^[A-Za-z0-9_.:@-]{1,256}$/;
export type CalendarEvidenceObservation={
 intentId:string;visitId:string;visitRevision:number;
 state:"uncertain"|"confirmed";evidenceRef?:string;providerEventId?:string;
};
function validRef(value:unknown):value is string{return typeof value==="string"&&ref.test(value);}
const reject=()=>Error("Calendar evidence cannot be recorded.");

/** Trusted reconciliation only. There is no provider call, retry, HTTP entry
 * point or permission change. An already claimed operation can be resolved
 * while held; a new provider call still requires active authority and claim. */
export async function recordCalendarEvidenceInTransaction(
 store:WorkflowTransactionStore,scope:CaseIdentity,claimRef:string,observed:CalendarEvidenceObservation
):Promise<CalendarIntent>{
 if(!validRef(claimRef)||!validRef(observed.intentId)||!validRef(observed.visitId)||
    !Number.isSafeInteger(observed.visitRevision)||observed.visitRevision<0||
    !["uncertain","confirmed"].includes(observed.state)||
    (observed.state==="uncertain"&&(observed.evidenceRef!==undefined||observed.providerEventId!==undefined))||
    (observed.state==="confirmed"&&(!validRef(observed.evidenceRef)||(observed.providerEventId!==undefined&&!validRef(observed.providerEventId)))))throw reject();
 return store.withLockedCase(scope,async tx=>{
  if(tx.authority.kind!=="verified"||!sameCase(tx.authority.authority,scope)||
    !["active","hold"].includes(tx.authority.authority.phase)||!Number.isSafeInteger(tx.authority.authority.revision)||tx.authority.authority.revision<0||
    !tx.readCalendarEvidence||!tx.writeCalendarEvidence)throw reject();
  checkedCase(tx.facts,scope);
  const visit=tx.facts.visits.find(v=>v.id===observed.visitId);
  if(!visit||observed.visitRevision>visit.revision)throw reject();
  const rows=requireTrustedVisitIntents(scope,visit.id,await tx.calendarIntentsForVisit(visit.id));
  const seen=rows.find(x=>x.intentId===observed.intentId&&x.visitRevision===observed.visitRevision);
  if(!seen||calendarRevisionForVisit(rows,visit.id)!==seen.visitRevision||seen.state==="pending")throw reject();
  const current=await tx.readCalendarEvidence(seen.intentId,seen.visitId,seen.visitRevision);
  if(!current||!sameCase(current,scope)||current.claimRef!==claimRef||
     current.intentId!==seen.intentId||current.visitId!==seen.visitId||current.visitRevision!==seen.visitRevision||
     current.action!==seen.action||current.state!==seen.state)throw reject();
  const next=reconcileCalendarIntent(current,scope,observed);
  if(next.state===current.state&&next.evidenceRef===current.evidenceRef&&next.providerEventId===current.providerEventId)return current;
  if(await tx.writeCalendarEvidence(current,next)!==1)throw reject();
  return next;
 });
}
