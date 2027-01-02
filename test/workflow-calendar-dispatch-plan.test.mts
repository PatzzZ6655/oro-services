import test from "node:test";
import assert from "node:assert/strict";
import {calendarDispatchDigest,planCalendarDispatch,type CalendarAdmission,type CalendarDispatchPlan,type CalendarDispatchRecord} from "@/lib/platform/workflow/calendar-dispatch-plan";
import type {CalendarIntent} from "@/lib/platform/workflow/authority";
import type {CaseIdentity,WorkVisit} from "@/lib/platform/workflow/work-scope";
const scope:CaseIdentity={orgId:"fixture",legalEntityId:"emoro",jobId:"a".repeat(32)};
const admission:CalendarAdmission={...scope,visitId:"visit-a",calendarId:"fixture@example.test",ownership:"new_managed"};
const visit=(revision:number,status:WorkVisit["status"]="booked",date="2027-01-05",time="morning"):WorkVisit=>({...scope,id:admission.visitId,revision,status,itemIds:["item"],access:"verified",date,time,history:[]});
const pending=(revision:number,action:CalendarIntent["action"]="reconcile_slot"):CalendarDispatchRecord=>({intent:{...scope,visitId:admission.visitId,intentId:"intent-"+revision,visitRevision:revision,action,state:"pending"}});
const finish=(row:CalendarDispatchRecord,plan:CalendarDispatchPlan):CalendarDispatchRecord=>({intent:{...row.intent,state:"confirmed",claimRef:"fixture-claim",evidenceRef:"fixture-proof",providerEventId:row.intent.action==="reconcile_slot"?plan.eventId!:undefined},plan,planSha256:calendarDispatchDigest(plan)});
const newPlan=(v:WorkVisit,rows:CalendarDispatchRecord[],a=admission)=>planCalendarDispatch(scope,v,a,rows);
test("booking creates a deterministic generation; attendance does not change its ID",()=>{
 const row=pending(2),a=newPlan(visit(2),[row]),b=newPlan(visit(4,"on_site"),[row]);
 assert.equal(a.operation,"insert");assert.match(a.eventId!,/^[0-9a-f]{64}$/);assert.deepEqual(a,b);assert.equal(calendarDispatchDigest(a),calendarDispatchDigest(JSON.parse(JSON.stringify(a))));
});
test("rescheduling updates the same event, cancellation retires it, rebooking has fresh identity",()=>{
 const book=pending(2),p1=newPlan(visit(2),[book]),c1=finish(book,p1);
 const move=pending(3),p2=newPlan(visit(3,"booked","2027-01-06","14:30"),[c1,move]),c2=finish(move,p2);
 assert.equal(p2.operation,"update");assert.equal(p2.eventId,p1.eventId);assert.equal(p2.generationId,p1.generationId);assert.equal(p2.previousIntentId,c1.intent.intentId);
 const withdraw=pending(4,"remove_slot"),p3=newPlan(visit(4,"proposed"),[c1,c2,withdraw]),c3=finish(withdraw,p3);
 assert.equal(p3.operation,"delete");assert.equal(p3.eventId,p1.eventId);assert.equal(p3.slot,null);
 const again=pending(5),p4=newPlan(visit(5,"booked","2027-01-07","afternoon"),[c1,c2,c3,again]);
 assert.equal(p4.operation,"insert");assert.notEqual(p4.eventId,p1.eventId);assert.notEqual(p4.generationId,p1.generationId);assert.equal(p4.previousIntentId,c3.intent.intentId);
});
test("unstarted older intent does not allocate or mutate an event",()=>{
 const p=newPlan(visit(3),[pending(2),pending(3)]);
 assert.equal(p.operation,"insert");assert.notEqual(p.eventId,newPlan(visit(2),[pending(2)]).eventId);
 const r=newPlan(visit(4,"cancelled"),[pending(2),pending(3),pending(4,"remove_slot")]);
 assert.equal(r.operation,"none");assert.equal(r.eventId,null);
});
test("same date and time in two visits or entities cannot identify their events",()=>{
 const row=pending(2),base=newPlan(visit(2),[row]);
 const other={...scope,legalEntityId:"emporo"};
 const second=planCalendarDispatch(other,{...visit(2),...other},{...admission,...other},[{intent:{...row.intent,...other}}]);
 const third=planCalendarDispatch(scope,{...visit(2),id:"visit-b"},{...admission,visitId:"visit-b"},[{intent:{...row.intent,visitId:"visit-b"}}]);
 assert.notEqual(base.eventId,second.eventId);assert.notEqual(base.eventId,third.eventId);
});
test("historical ownership, primary alias, wrong scope, missing/duplicate history are review-only",()=>{
 const row=pending(2);
 for(const a of [{...admission,ownership:"historical_review" as const},{...admission,calendarId:"primary"},{...admission,legalEntityId:"emporo"},{...admission,visitId:"other"}])
  assert.throws(()=>newPlan(visit(2),[row],a),/requires exact/);
 assert.throws(()=>newPlan(visit(2),[]));assert.throws(()=>newPlan(visit(2),[row,row]));assert.throws(()=>newPlan(visit(1),[row]));
});
test("held or incomplete previous provider evidence cannot be bypassed",()=>{
 const row=pending(2),next=pending(3);
 for(const state of ["claimed","uncertain","confirmed"] as const)
  assert.throws(()=>newPlan(visit(3),[{intent:{...row.intent,state,claimRef:"claim"}},next]),/requires exact/);
 const confirmed=finish(row,newPlan(visit(2),[row]));
 assert.throws(()=>newPlan(visit(3),[{...confirmed,planSha256:"wrong"},next]));
 assert.throws(()=>newPlan(visit(3),[{...confirmed,intent:{...confirmed.intent,providerEventId:"wrong"}},next]));
 assert.throws(()=>newPlan(visit(3),[confirmed,next],{...admission,calendarId:"other@example.test"}));
 const wrong={...confirmed.plan!,eventId:"wrong"};
 assert.throws(()=>newPlan(visit(3),[{...confirmed,plan:wrong,planSha256:calendarDispatchDigest(wrong)},next]));
});
test("status/date/slot/authority mismatches cannot create a provider event",()=>{
 const row=pending(2);
 for(const v of [visit(2,"proposed"),{...visit(2),access:"unverified" as const},visit(2,"booked","2027-02-30"),visit(2,"booked","2027-01-05","25:00")])
  assert.throws(()=>newPlan(v,[row]));
 assert.throws(()=>newPlan(visit(2),[pending(2,"remove_slot")]));
});
