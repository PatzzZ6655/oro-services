import test from "node:test";
import assert from "node:assert/strict";
import {executeVisitCommand,requireOperationalWriter,transitionAuthority,claimCalendarIntent,reconcileCalendarIntent,calendarRetryAllowed,type WorkflowAuthority,type WorkflowActor,type VisitCommand,type WorkflowReceipt,type CalendarIntent,type WorkflowTransactionStore,type LockedWorkflowTransaction} from "@/lib/platform/workflow/authority";
import type {CaseFacts,CaseIdentity,WorkItem} from "@/lib/platform/workflow/work-scope";
const scope:CaseIdentity={orgId:"demo",legalEntityId:"entity-a",jobId:"a".repeat(32)};
const actor:WorkflowActor={actorId:"staff-a",scope,canEditVisit:true};
const item:WorkItem={...scope,id:"work-a",description:"Fictional approved work",authority:"approved",approvalRef:"demo-ref",progress:"not_started",charging:"chargeable",blockers:[],reportRequired:false};
const initial:CaseFacts={identity:scope,revision:0,items:[item],visits:[]};
const active:WorkflowAuthority={...scope,phase:"active",revision:2};
function memory(authority=active){
 let facts=structuredClone(initial),receipts:WorkflowReceipt[]=[],intents:CalendarIntent[]=[],tail=Promise.resolve(),fail=false;
 const store:WorkflowTransactionStore={withLockedCase:<T,>(s:CaseIdentity,fn:(tx:LockedWorkflowTransaction)=>Promise<T>)=>{
  const prev=tail;let release!:()=>void;tail=new Promise<void>(r=>{release=r});
  return prev.then(async()=>{
   try{if(JSON.stringify(s)!==JSON.stringify(scope))throw Error("scope unavailable");
    const local={facts:structuredClone(facts),receipts:structuredClone(receipts),intents:structuredClone(intents)};
    const result=await fn({authority:{kind:"verified",authority},facts:local.facts,
      receipt:async id=>local.receipts.find(r=>r.intentId===id)??null,
      calendarIntentsForVisit:async id=>local.intents.filter(i=>i.visitId===id),
      claimPendingCalendarIntent:async(intentId,visitId,visitRevision,claimRef)=>{
       const row=local.intents.find(i=>i.intentId===intentId&&i.visitId===visitId&&i.visitRevision===visitRevision&&i.state==="pending");
       if(!row)return 0;
       local.intents=local.intents.map(i=>i===row?{...i,state:"claimed" as const,claimRef}:i);
       return 1;
      },
      save:async(n,r,c)=>{local.facts=n;local.receipts.push(r);if(c)local.intents.push(c);if(fail)throw Error("simulated rollback");}});
    facts=local.facts;receipts=local.receipts;intents=local.intents;return result;
   }finally{release();}
  });
 }};
 return {store,state:()=>structuredClone({facts,receipts,intents}),fail:()=>{fail=true},setIntent:(i:CalendarIntent)=>{intents=intents.map(x=>x.intentId===i.intentId?i:x)}};
}
const add:VisitCommand={intentId:"add-intent",expectedAuthorityRevision:2,expectedCaseRevision:0,change:{kind:"add",visitId:"visit-1",itemIds:["work-a"]}};
const access:VisitCommand={intentId:"access-intent",expectedAuthorityRevision:2,expectedCaseRevision:1,change:{kind:"record_access",visitId:"visit-1",expectedVisitRevision:0,evidenceRef:"fictional call agreement",reason:"Confirmed access by phone"}};
const schedule:VisitCommand={intentId:"schedule-intent",expectedAuthorityRevision:2,expectedCaseRevision:2,change:{kind:"reschedule",visitId:"visit-1",expectedVisitRevision:1,date:"2027-01-05",agreed:true,reason:"Time agreed"}};
test("authoritative writer denies every legacy path on prepared, active or held case and failed read",()=>{
 for(const writer of ["legacy_booking","legacy_import","legacy_calendar","legacy_depart","legacy_leave","legacy_card","legacy_copy"] as const){
  assert.equal(requireOperationalWriter(scope,{kind:"verified",authority:{...active,phase:"legacy"}},writer).phase,"legacy");
  for(const phase of ["prepared","active","hold"] as const)assert.throws(()=>requireOperationalWriter(scope,{kind:"verified",authority:{...active,phase}},writer),/fenced/);
  assert.throws(()=>requireOperationalWriter(scope,{kind:"unavailable"},writer),/unverified/);
  assert.throws(()=>requireOperationalWriter({...scope,legalEntityId:"foreign"},{kind:"verified",authority:{...active,phase:"legacy"}},writer),/unverified/);
 }
});
test("rollback holds new history, never reopens legacy authority",()=>{
 const prepared=transitionAuthority({...active,phase:"legacy",revision:0},"prepared",0);
 const enrolled=transitionAuthority(prepared,"active",1);
 const held=transitionAuthority(enrolled,"hold",2);
 assert.equal(held.phase,"hold");assert.throws(()=>transitionAuthority(held,"legacy",3),/cannot restore/);
 assert.throws(()=>requireOperationalWriter(scope,{kind:"verified",authority:held},"central",3),/not admitted/);
});
test("simultaneous identical command exact once; differing payload or stale revision held",async()=>{
 const m=memory();const [a,b]=await Promise.all([executeVisitCommand(m.store,actor,add),executeVisitCommand(m.store,actor,add)]);
 assert.deepEqual(a,b);assert.equal(m.state().facts.visits.length,1);assert.equal(m.state().receipts.length,1);
 await assert.rejects(executeVisitCommand(m.store,actor,{...add,change:{...add.change,visitId:"different"}} as VisitCommand),/already used/);
 await assert.rejects(executeVisitCommand(m.store,actor,{...add,intentId:"fresh"}),/changed/);
});
test("permission, cross entity, held authority and stale version fail before writing",async()=>{
 const m=memory();
 await assert.rejects(executeVisitCommand(m.store,{...actor,canEditVisit:false},add),/not authorised/);
 await assert.rejects(executeVisitCommand(m.store,{...actor,scope:{...scope,legalEntityId:"foreign"}},add),/scope unavailable/);
 await assert.rejects(executeVisitCommand(memory({...active,phase:"hold"}).store,actor,add),/not admitted/);
 await assert.rejects(executeVisitCommand(m.store,actor,{...add,expectedAuthorityRevision:1}),/not admitted/);
 assert.equal(m.state().receipts.length,0);
});
test("add unscheduled, record access, book produces one provider intent; no send on retry",async()=>{
 const m=memory();
 await executeVisitCommand(m.store,actor,add);assert.equal(m.state().intents.length,0);
 await executeVisitCommand(m.store,actor,access);assert.equal(m.state().intents.length,0);
 const a=await executeVisitCommand(m.store,actor,schedule);
 const b=await executeVisitCommand(m.store,actor,schedule);assert.deepEqual(a,b);
 const s=m.state();assert.equal(s.facts.visits[0]?.status,"booked");assert.equal(s.facts.visits[0]?.accessEvidenceRef,"fictional call agreement");assert.equal(s.intents.length,1);
 assert.equal(s.intents[0]?.visitRevision,2);
});
test("failure after tentative state/receipt/intent rolls back all three",async()=>{
 const m=memory();await executeVisitCommand(m.store,actor,add);await executeVisitCommand(m.store,actor,access);const before=m.state();m.fail();
 await assert.rejects(executeVisitCommand(m.store,actor,schedule),/rollback/);assert.deepEqual(m.state(),before);
});
test("provider worker claims one exact revision; uncertainty holds future change, no automatic retry",async()=>{
 const m=memory();for(const c of [add,access,schedule])await executeVisitCommand(m.store,actor,c);
 const pending=m.state().intents[0]!;
 const bookedIntents=m.state().intents;
 assert.throws(()=>claimCalendarIntent(pending,scope,1,"claim",bookedIntents),/cannot be claimed/);
 const claimed=claimCalendarIntent(pending,scope,2,"claim-1",bookedIntents);assert.equal(calendarRetryAllowed(claimed,scope),false);
 assert.throws(()=>claimCalendarIntent(claimed,scope,2,"claim-2",bookedIntents),/cannot be claimed/);
 const observed={intentId:claimed.intentId,visitId:claimed.visitId,visitRevision:claimed.visitRevision};
 const uncertain=reconcileCalendarIntent(claimed,scope,{...observed,state:"uncertain"});m.setIntent(uncertain);
 assert.equal(calendarRetryAllowed(uncertain,scope),false);
 const cancel:VisitCommand={intentId:"cancel",expectedAuthorityRevision:2,expectedCaseRevision:3,change:{kind:"cancel",visitId:"visit-1",expectedVisitRevision:2,reason:"Tenant cancels"}};
 await assert.rejects(executeVisitCommand(m.store,actor,cancel),/reconciliation/);
 assert.equal(m.state().facts.visits[0]?.status,"booked");assert.equal(m.state().receipts.length,3);
 assert.throws(()=>reconcileCalendarIntent(uncertain,scope,{...observed,visitId:"another",state:"confirmed",evidenceRef:"verified",providerEventId:"event"}),/does not match/);
 const confirmed=reconcileCalendarIntent(uncertain,scope,{...observed,state:"confirmed",evidenceRef:"verified event",providerEventId:"event"});m.setIntent(confirmed);
 await executeVisitCommand(m.store,actor,cancel);const final=m.state();assert.equal(final.facts.visits[0]?.status,"cancelled");assert.equal(final.intents.length,2);assert.equal(final.intents[1]?.action,"remove_slot");assert.equal(final.facts.visits[0]?.history.length,3);
 assert.throws(()=>reconcileCalendarIntent(confirmed,scope,{...observed,state:"uncertain"}),/cannot be overwritten/);
});

test("booking then proposed change then cancellation carries latest removal intent; older pending intent cannot claim",async()=>{
 const m=memory();for(const c of [add,access,schedule])await executeVisitCommand(m.store,actor,c);
 const move:VisitCommand={intentId:"move",expectedAuthorityRevision:2,expectedCaseRevision:3,change:{kind:"reschedule",visitId:"visit-1",expectedVisitRevision:2,date:"2027-01-06",agreed:false,reason:"new time not confirmed"}};
 await executeVisitCommand(m.store,actor,move);
 const cancel:VisitCommand={intentId:"cancel",expectedAuthorityRevision:2,expectedCaseRevision:4,change:{kind:"cancel",visitId:"visit-1",expectedVisitRevision:3,reason:"customer cancelled"}};
 await executeVisitCommand(m.store,actor,cancel);
 const state=m.state(),latest=state.intents.at(-1)!;
 assert.equal(latest.action,"remove_slot");assert.equal(latest.visitRevision,4);
 assert.throws(()=>claimCalendarIntent(state.intents[0]!,scope,4,"stale-claim",state.intents),/cannot be claimed/);
 assert.throws(()=>claimCalendarIntent(state.intents[1]!,scope,4,"stale-claim",state.intents),/cannot be claimed/);
 assert.equal(claimCalendarIntent(latest,scope,4,"valid-claim",state.intents).state,"claimed");
});
test("access edit cannot stale an unreconciled calendar reservation",async()=>{
 const m=memory();for(const c of [add,access,schedule])await executeVisitCommand(m.store,actor,c);
 await assert.rejects(executeVisitCommand(m.store,actor,{intentId:"access-update",expectedAuthorityRevision:2,expectedCaseRevision:3,change:{kind:"record_access",visitId:"visit-1",expectedVisitRevision:2,reason:"New info",evidenceRef:"fixture"}}),/reconciliation/);
 assert.equal(m.state().facts.visits[0]?.revision,2);
});
