// Synthetic provider only. No credentials, sockets, HTTP or production caller.
// Model exact visit-owned event IDs and the ambiguous response boundary.
import {createHash} from "node:crypto";
import {sameCase,type CaseIdentity} from "@/lib/platform/workflow/work-scope";
import {claimCalendarIntentInTransaction,type CalendarIntent,type WorkflowTransactionStore} from "@/lib/platform/workflow/authority";
import {recordCalendarEvidenceInTransaction} from "@/lib/platform/workflow/calendar-evidence";

type Slot = {date:string;time:string};
type Event = CaseIdentity & {visitId:string;eventId:string;revision:number;slot:Slot};
const key=(scope:CaseIdentity,visitId:string)=>createHash("sha256").update(JSON.stringify([scope.orgId,scope.legalEntityId,scope.jobId,visitId])).digest("hex");
const exact=(e:Event,scope:CaseIdentity,intent:CalendarIntent)=>sameCase(e,scope)&&e.visitId===intent.visitId&&e.eventId===key(scope,intent.visitId);
export class SyntheticCalendar {
 private events=new Map<string,Event>();
 writes=0;
 failAfterWrite=false;
 unavailable=false;
 seed(event:Event){this.events.set(event.eventId,structuredClone(event));}
 read(eventId:string):Event|null{
  if(this.unavailable)throw Error("read unavailable");
  const row=this.events.get(eventId);return row?structuredClone(row):null;
 }
 apply(scope:CaseIdentity,intent:CalendarIntent,slot?:Slot){
  const id=key(scope,intent.visitId),old=this.read(id);
  if(old&&(!exact(old,scope,intent)||old.revision>=intent.visitRevision))throw Error("wrong owner or revision");
  if(intent.action==="reconcile_slot"){
   if(!slot)throw Error("missing slot");
   this.events.set(id,{...scope,visitId:intent.visitId,eventId:id,revision:intent.visitRevision,slot});
  }else{
   if(!old)throw Error("absence cannot be mutated");
   this.events.delete(id);
  }
  this.writes++;
  if(this.failAfterWrite){this.failAfterWrite=false;throw Error("response lost after mutation");}
 }
 eventId(scope:CaseIdentity,visitId:string){return key(scope,visitId);}
}

/** Exact read-back, not a second mutation. A mismatch stays unresolved. */
export async function recoverSyntheticCalendar(store:WorkflowTransactionStore,provider:SyntheticCalendar,scope:CaseIdentity,intent:CalendarIntent,claimRef:string,slot?:Slot){
 const eventId=key(scope,intent.visitId);
 const base={intentId:intent.intentId,visitId:intent.visitId,visitRevision:intent.visitRevision};
 let verified=false;
 try{
  const row=provider.read(eventId);
  verified=intent.action==="remove_slot"?row===null:
   Boolean(row&&exact(row,scope,intent)&&row.revision===intent.visitRevision&&slot&&row.slot.date===slot.date&&row.slot.time===slot.time);
 }catch{/* read unavailable is not absence */}
 return recordCalendarEvidenceInTransaction(store,scope,claimRef,verified?{...base,state:"confirmed",evidenceRef:"synthetic-"+intent.intentId,providerEventId:intent.action==="reconcile_slot"?eventId:undefined}:{...base,state:"uncertain"});
}

/** Exercise only the approved DB primitive and a single synthetic side effect.
 * A real transport must separately verify calendar ownership and conditional
 * provider writes; this harness is not a production dispatch implementation. */
export async function dispatchSyntheticCalendar(store:WorkflowTransactionStore,provider:SyntheticCalendar,scope:CaseIdentity,intent:CalendarIntent,currentRevision:number,claimRef:string,slot?:Slot){
 await claimCalendarIntentInTransaction(store,scope,intent,currentRevision,claimRef);
 const base={intentId:intent.intentId,visitId:intent.visitId,visitRevision:intent.visitRevision};
 try{
  provider.apply(scope,intent,slot);
 }catch{
  return recordCalendarEvidenceInTransaction(store,scope,claimRef,{...base,state:"uncertain"});
 }
 return recoverSyntheticCalendar(store,provider,scope,intent,claimRef,slot);
}
