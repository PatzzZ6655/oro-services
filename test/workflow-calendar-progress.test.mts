import test from "node:test";
import assert from "node:assert/strict";
import {executeVisitCommand,claimCalendarIntent,claimCalendarIntentInTransaction,calendarRevisionForVisit,type WorkflowActor,type VisitCommand,type WorkflowReceipt,type CalendarIntent,type WorkflowTransactionStore,type LockedWorkflowTransaction} from "@/lib/platform/workflow/authority";
import {projectWorkCase,type CaseFacts,type CaseIdentity,type WorkItem} from "@/lib/platform/workflow/work-scope";


const scope:CaseIdentity={orgId:"demo",legalEntityId:"emoro",jobId:"a".repeat(32)};
const actor:WorkflowActor={actorId:"staff-a",scope,canEditVisit:true};
const item:WorkItem={...scope,id:"work-a",description:"Fictional approved work",authority:"approved",approvalRef:"demo-ref",progress:"not_started",charging:"chargeable",blockers:[],reportRequired:false};

function memory(){
 let facts:CaseFacts={identity:scope,revision:0,items:[item],visits:[]};
 let receipts:WorkflowReceipt[]=[],intents:CalendarIntent[]=[],tail=Promise.resolve();
 const store:WorkflowTransactionStore={withLockedCase:<T,>(s:CaseIdentity,fn:(tx:LockedWorkflowTransaction)=>Promise<T>)=>{
  const prev=tail;let release!:()=>void;tail=new Promise<void>(r=>{release=r});
  return prev.then(async()=>{
   try{
    const local={facts:structuredClone(facts),receipts:structuredClone(receipts),intents:structuredClone(intents)};
    const result=await fn({authority:{kind:"verified",authority:{...scope,phase:"active",revision:2}},facts:local.facts,
      receipt:async id=>local.receipts.find(r=>r.intentId===id)??null,
      calendarIntentsForVisit:async id=>local.intents.filter(i=>i.visitId===id),
      claimPendingCalendarIntent:async(intentId,visitId,visitRevision,claimRef)=>{
       const row=local.intents.find(i=>i.intentId===intentId&&i.visitId===visitId&&i.visitRevision===visitRevision&&i.state==="pending");
       if(!row)return 0;
       local.intents=local.intents.map(i=>i===row?{...i,state:"claimed" as const,claimRef}:i);
       return 1;
      },
      save:async(n,r,c)=>{local.facts=n;local.receipts.push(r);if(c)local.intents.push(c);}});
    facts=local.facts;receipts=local.receipts;intents=local.intents;return result;
   }finally{release();}
  });
 }};
 return {store,state:()=>structuredClone({facts,receipts,intents})};
}
const cmd=(intentId:string,expectedCaseRevision:number,change:VisitCommand["change"]):VisitCommand=>({intentId,expectedAuthorityRevision:2,expectedCaseRevision,change});

async function book(m:ReturnType<typeof memory>){
 await executeVisitCommand(m.store,actor,cmd("add",0,{kind:"add",visitId:"visit-1",itemIds:["work-a"]}));
 await executeVisitCommand(m.store,actor,cmd("access",1,{kind:"record_access",visitId:"visit-1",expectedVisitRevision:0,reason:"access",evidenceRef:"call"}));
 await executeVisitCommand(m.store,actor,cmd("book",2,{kind:"reschedule",visitId:"visit-1",expectedVisitRevision:1,date:"2027-01-05",time:"morning",agreed:true,appointmentEvidenceRef:"agreed",reason:"booked"}));
}

test("booked attendance keeps one claimable calendar reconcile and does not duplicate the booking",async()=>{
 const m=memory();
 await book(m);
 const booked=m.state();
 assert.equal(booked.facts.visits[0]?.revision,2);
 assert.equal(booked.intents.length,1);
 assert.equal(booked.intents[0]?.action,"reconcile_slot");
 assert.equal(calendarRevisionForVisit(booked.intents,"visit-1"),2);
 await executeVisitCommand(m.store,actor,cmd("depart",3,{kind:"depart",visitId:"visit-1",expectedVisitRevision:2,reason:"left yard"}));
 await executeVisitCommand(m.store,actor,cmd("arrive",4,{kind:"arrive",visitId:"visit-1",expectedVisitRevision:3,reason:"on site"}));
 await executeVisitCommand(m.store,actor,cmd("complete",5,{kind:"complete",visitId:"visit-1",expectedVisitRevision:4,reason:"visit finished"}));
 const done=m.state();
 assert.equal(done.facts.visits[0]?.status,"complete");
 assert.equal(done.facts.visits[0]?.revision,5);
 assert.equal(done.intents.length,1);
 assert.equal(done.intents.filter(i=>i.action==="reconcile_slot").length,1);
 assert.equal(calendarRevisionForVisit(done.intents,"visit-1"),2);
 assert.equal(claimCalendarIntent(done.intents[0]!,scope,done.facts.visits[0]!.revision,"claim-after-progress",done.intents).state,"claimed");
});

test("reschedule between booking and attendance creates one new reconcile and leaves the old booking unclaimable",async()=>{
 const m=memory();
 await book(m);
 await executeVisitCommand(m.store,actor,cmd("move",3,{kind:"reschedule",visitId:"visit-1",expectedVisitRevision:2,date:"2027-01-06",time:"14:30",agreed:true,appointmentEvidenceRef:"moved",reason:"tenant moved the time"}));
 const moved=m.state();
 assert.equal(moved.intents.length,2);
 assert.equal(moved.intents.filter(i=>i.action==="reconcile_slot").length,2);
 assert.equal(calendarRevisionForVisit(moved.intents,"visit-1"),3);
 assert.throws(()=>claimCalendarIntent(moved.intents[0]!,scope,3,"stale",moved.intents),/cannot be claimed/);
 await executeVisitCommand(m.store,actor,cmd("depart",4,{kind:"depart",visitId:"visit-1",expectedVisitRevision:3,reason:"left yard"}));
 await executeVisitCommand(m.store,actor,cmd("arrive",5,{kind:"arrive",visitId:"visit-1",expectedVisitRevision:4,reason:"on site"}));
 await executeVisitCommand(m.store,actor,cmd("complete",6,{kind:"complete",visitId:"visit-1",expectedVisitRevision:5,reason:"visit finished"}));
 const done=m.state();
 assert.equal(done.intents.length,2);
 assert.equal(done.facts.visits[0]?.date,"2027-01-06");
 assert.equal(done.facts.visits[0]?.time,"14:30");
 assert.equal(calendarRevisionForVisit(done.intents,"visit-1"),3);
 assert.throws(()=>claimCalendarIntent(done.intents[0]!,scope,done.facts.visits[0]!.revision,"stale",done.intents),/cannot be claimed/);
 assert.equal(claimCalendarIntent(done.intents[1]!,scope,done.facts.visits[0]!.revision,"claim-latest",done.intents).state,"claimed");
});

test("on-site no-access keeps work open, asks to rebook, and retires the booked slot once",async()=>{
 const m=memory();
 await book(m);
 await executeVisitCommand(m.store,actor,cmd("depart",3,{kind:"depart",visitId:"visit-1",expectedVisitRevision:2,reason:"left yard"}));
 await executeVisitCommand(m.store,actor,cmd("arrive",4,{kind:"arrive",visitId:"visit-1",expectedVisitRevision:3,reason:"on site"}));
 await executeVisitCommand(m.store,actor,cmd("no-access",5,{kind:"record_no_access",visitId:"visit-1",expectedVisitRevision:4,reason:"nobody answered"}));
 const missed=m.state();
 assert.equal(missed.facts.visits[0]?.status,"no_access");
 assert.equal(missed.facts.items[0]?.progress,"not_started");
 assert.equal(projectWorkCase(missed.facts,scope).next,"book_visit");
 assert.equal(missed.intents.length,2);
 assert.equal(missed.intents[1]?.action,"remove_slot");
 assert.equal(calendarRevisionForVisit(missed.intents,"visit-1"),5);
 assert.throws(()=>claimCalendarIntent(missed.intents[0]!,scope,5,"stale",missed.intents),/cannot be claimed/);
 assert.equal(claimCalendarIntent(missed.intents[1]!,scope,5,"remove",missed.intents).state,"claimed");
});

test("claim fails closed without a trusted complete intent list",async()=>{
 const m=memory();
 await book(m);
 await executeVisitCommand(m.store,actor,cmd("move",3,{kind:"reschedule",visitId:"visit-1",expectedVisitRevision:2,date:"2027-01-06",time:"14:30",agreed:true,appointmentEvidenceRef:"moved",reason:"moved"}));
 const state=m.state(),stale=state.intents[0]!,latest=state.intents[1]!;
 assert.throws(()=>claimCalendarIntent(stale,scope,3,"omitted",undefined as unknown as CalendarIntent[]),/cannot be claimed/);
 assert.throws(()=>(claimCalendarIntent as (intent:CalendarIntent,claimScope:CaseIdentity,revision:number,claim:string)=>CalendarIntent)(stale,scope,3,"four-arg"),/cannot be claimed/);
 assert.throws(()=>claimCalendarIntent(latest,scope,3,"empty",[]),/cannot be claimed/);
 assert.throws(()=>claimCalendarIntent(latest,scope,3,"mixed",[{...latest,legalEntityId:"emporo"}]),/cannot be claimed/);
 assert.throws(()=>claimCalendarIntent(latest,scope,3,"mixed-job",[{...latest,jobId:"b".repeat(32)}]),/cannot be claimed/);
 assert.throws(()=>claimCalendarIntent(latest,scope,3,"mixed-visit",[{...latest,visitId:"other-visit"}]),/cannot be claimed/);
 assert.throws(()=>claimCalendarIntent(latest,scope,3,"dup",[latest,latest]),/cannot be claimed/);
 assert.throws(()=>claimCalendarIntent(stale,scope,3,"stale",state.intents),/cannot be claimed/);
 assert.equal(claimCalendarIntent(latest,scope,3,"latest",state.intents).state,"claimed");
 assert.equal((await claimCalendarIntentInTransaction(m.store,scope,latest,3,"locked")).state,"claimed");
});

test("cancelled booking intent cannot be claimed",async()=>{
 const m=memory();
 await book(m);
 await executeVisitCommand(m.store,actor,cmd("cancel",3,{kind:"cancel",visitId:"visit-1",expectedVisitRevision:2,reason:"customer cancelled"}));
 const state=m.state(),booked=state.intents[0]!,removed=state.intents[1]!;
 assert.equal(booked.action,"reconcile_slot");
 assert.equal(removed.action,"remove_slot");
 assert.throws(()=>claimCalendarIntent(booked,scope,3,"old-booking",state.intents),/cannot be claimed/);
 assert.equal(claimCalendarIntent(removed,scope,3,"remove",state.intents).state,"claimed");
 await assert.rejects(claimCalendarIntentInTransaction(m.store,scope,booked,3,"old-booking"),/cannot be claimed/);
});

test("atomic provider claim refuses held, unverified or mixed-scope authority before any state change",async()=>{
 const m=memory();await book(m);
 const snap=m.state(),pending=snap.intents[0]!;
 for(const authority of [
   {kind:"verified",authority:{...scope,phase:"hold",revision:3}},
   {kind:"verified",authority:{...scope,phase:"prepared",revision:3}},
   {kind:"verified",authority:{...scope,phase:"legacy",revision:0}},
   {kind:"verified",authority:{...scope,legalEntityId:"emporo",phase:"active",revision:2}},
   {kind:"verified",authority:{...scope,phase:"active",revision:-1}},
   {kind:"unavailable"}
 ] as const){
   let claimCalls=0;
   const held:WorkflowTransactionStore={withLockedCase:(s,fn)=>m.store.withLockedCase(s,tx=>fn({...tx,authority,claimPendingCalendarIntent:async(...args)=>{claimCalls++;return tx.claimPendingCalendarIntent(...args)}}))};
   await assert.rejects(claimCalendarIntentInTransaction(held,scope,pending,2,"worker-held"),/cannot be claimed/);
   assert.equal(claimCalls,0);assert.equal(m.state().intents[0]?.state,"pending");
 }
 const result=await claimCalendarIntentInTransaction(m.store,scope,pending,2,"worker-active");
 assert.equal(result.state,"claimed");assert.equal(m.state().intents[0]?.state,"claimed");
});
