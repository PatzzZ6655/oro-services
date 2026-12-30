import test from "node:test";
import assert from "node:assert/strict";
import {melbourneStart} from "@/lib/job-status/pre-visit";
import {planN2ReminderRecovery,compareN2ReminderRecovery,readN2MaintenanceVisits,type N2VisitRecoveryFact} from "@/lib/platform/cutover/n2-reminder-recovery";
import type {Query} from "@/lib/jobs/queries";
const stamp=(time:string)=>"2026-12-30T"+time;
const fact=(key:string,time:string,recorded=false):N2VisitRecoveryFact=>({jobId:"a".repeat(32),visitKey:key,business:"emporo",startStamp:stamp(time),startAt:new Date(melbourneStart("2026-12-30",time)!).toISOString(),alertedStamp:recorded?stamp(time):""});
const utc=(time:string)=>new Date(melbourneStart("2026-12-30",time)!).toISOString();
const window={start:utc("10:00"),end:utc("10:45"),firstNaturalCycle:utc("10:45")};
test("fence crossing entire 45–75 minute window vs remaining natural cycle are distinguished, never marked delivered",()=>{
 const plan=planN2ReminderRecovery({window,facts:[fact("expired","11:15"),fact("inclusive-boundary","11:30"),fact("recorded","11:15",true),fact("after-window","13:00")],sourceComplete:true});
 assert.equal(plan.reviewOnly,true);assert.equal(plan.manualReview,1);
 assert.deepEqual(Object.fromEntries(plan.affected.map(f=>[f.visitKey,f.classification])),{"expired":"manual-review","inclusive-boundary":"natural-window-remains","recorded":"recorded"});
 const later=planN2ReminderRecovery({window:{...window,firstNaturalCycle:new Date(Date.parse(window.end)+1).toISOString()},facts:[fact("inclusive-boundary","11:30")],sourceComplete:true});
 assert.equal(later.manualReview,1);
 const unverified=planN2ReminderRecovery({window:{...window,firstNaturalCycle:null},facts:[fact("inclusive-boundary","11:30")],sourceComplete:true});
 assert.equal(unverified.manualReview,1);
});
test("new/changed/removed visits in the same maintenance window are flagged, stale snapshots refused",()=>{
 const old=planN2ReminderRecovery({window,facts:[fact("removed","11:15"),fact("changed","11:15")],sourceComplete:true});
 const after=planN2ReminderRecovery({window,facts:[fact("changed","11:30"),fact("new","11:20")],sourceComplete:true});
 assert.deepEqual(compareN2ReminderRecovery(old,after).changes,[["changed","changed"],["new","added"],["removed","removed"]]);
 assert.throws(()=>planN2ReminderRecovery({window,facts:[],sourceComplete:false}),/incomplete/);
 assert.throws(()=>planN2ReminderRecovery({window,facts:[fact("dup","11:15"),fact("dup","11:30")],sourceComplete:true}),/duplicate/);
 assert.throws(()=>planN2ReminderRecovery({window,facts:[{...fact("wrong","11:15"),startAt:utc("11:20")}],sourceComplete:true}),/wall-clock/);
 assert.throws(()=>compareN2ReminderRecovery(old,{...after,window:{...after.window,end:utc("11:00")}}),/different approved window/);
});
test("maintenance source projection issues SELECT only and keeps no PII",async()=>{
 const calls:string[]=[];
 const q:Query=async(sql)=>{calls.push(sql);assert.match(sql,/^SELECT job_id,visit_key,business/);return [{job_id:"a".repeat(32),visit_key:"v",business:"emoro",visit_date:"2026-12-30",visit_time:"11:15",scheduled_at:"",alerted_start:"",address:"fixture excluded",tenants:"fixture excluded"}] as never[]};
 const facts=await readN2MaintenanceVisits(q);
 assert.equal(calls.length,1);assert.equal(facts[0]?.startAt,utc("11:15"));assert.doesNotMatch(JSON.stringify(facts),/address|tenants|fixture excluded/);
});
