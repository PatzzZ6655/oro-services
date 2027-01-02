import test from "node:test";
import assert from "node:assert/strict";
import {createWorkflowSchedulePost} from "@/lib/platform/workflow/schedule-http";
import {signJobsSession,JOBS_COOKIE} from "@/lib/jobs-app/session";
import type {VisitCommand,WorkflowTransactionStore,WorkflowReceipt,CalendarIntent} from "@/lib/platform/workflow/authority";
import type {CaseFacts} from "@/lib/platform/workflow/work-scope";
const scope={orgId:"fixture-org",legalEntityId:"emoro",jobId:"fixture-job"};
const staff="staff@example.test";
const sessionEnv=()=>{process.env.JOBS_SESSION_SECRET="fictional-test-secret-only";process.env.JOBS_ALLOWED_EMAILS=staff};
const cmd=(change:VisitCommand["change"],intentId:string,expectedCaseRevision:number)=>({mode:"workflow",business:"emoro",jobId:scope.jobId,notify:false,expectedAuthorityRevision:2,expectedCaseRevision,intentId,change});
const request=(body:unknown,cookie:string="",origin="https://fixture.example.test")=>new Request("https://fixture.example.test/jobs/api/schedule",{method:"POST",headers:{"content-type":"application/json",origin,cookie},body:JSON.stringify(body)});
function fixture(){
 let facts:CaseFacts={identity:scope,revision:0,items:[{...scope,id:"repair",description:"Unfinished work",authority:"approved",approvalRef:"fixture-ref",progress:"in_progress",charging:"no_charge",blockers:[],reportRequired:false}],visits:[]};
 let receipts:WorkflowReceipt[]=[];let intents:CalendarIntent[]=[];
 const store:WorkflowTransactionStore={withLockedCase:async(s,fn)=>{
  assert.deepEqual(s,scope);
  return fn({facts,authority:{kind:"verified",authority:{...scope,phase:"active",revision:2}},
   receipt:async id=>receipts.find(x=>x.intentId===id)??null,calendarIntentsForVisit:async id=>intents.filter(x=>x.visitId===id),
   claimPendingCalendarIntent:async()=>0,
   save:async(n,r,c)=>{facts=n;receipts.push(r);if(c)intents.push(c)}
  });
 }};
 let lookups=0;
 const post=createWorkflowSchedulePost({store,resolveActor:async(email,business,id)=>{lookups++;return email===staff&&business==="emoro"&&id===scope.jobId?{actorId:"fixture-staff",scope,canEditVisit:true}:null}});
 return {post,state:()=>({facts,receipts,intents,lookups})};
}
test("authenticated HTTP scheduling preserves explicit visit identity and appointment time; retry, cancel and historical slot",async()=>{
 sessionEnv();const cookie=JOBS_COOKIE+"="+await signJobsSession(staff),f=fixture();
 const add=cmd({kind:"add",visitId:"v1",itemIds:["repair"]},"add",0);
 assert.equal((await f.post(request(add,cookie))).status,200);
 const verify=cmd({kind:"record_access",visitId:"v1",expectedVisitRevision:0,reason:"Agreed access",evidenceRef:"fixture-call"},"access",1);
 assert.equal((await f.post(request(verify,cookie))).status,200);
 const book=cmd({kind:"reschedule",visitId:"v1",expectedVisitRevision:1,date:"2027-01-05",time:"morning",agreed:true,appointmentEvidenceRef:"fixture-agreement",reason:"Agreed time"},"book",2);
 const first=await (await f.post(request(book,cookie))).json();const repeat=await (await f.post(request(book,cookie))).json();
 assert.deepEqual(first,repeat);assert.equal(first.sends,false);
 assert.equal(f.state().facts.visits[0]?.time,"morning");assert.equal(f.state().intents.length,1);
 const move=cmd({kind:"reschedule",visitId:"v1",expectedVisitRevision:2,date:"2027-01-06",time:"14:30",agreed:false,reason:"Customer asked to move"},"move",3);
 assert.equal((await f.post(request(move,cookie))).status,200);
 assert.equal(f.state().facts.visits[0]?.time,"14:30");
 assert.equal(f.state().facts.visits[0]?.history.at(-1)?.time,"morning");
 assert.equal(f.state().facts.visits[0]?.history.at(-1)?.appointmentEvidenceRef,"fixture-agreement");
 assert.equal(f.state().facts.visits[0]?.appointmentEvidenceRef,undefined);
 const cancel=cmd({kind:"cancel",visitId:"v1",expectedVisitRevision:3,reason:"Customer cancelled"},"cancel",4);
 assert.equal((await f.post(request(cancel,cookie))).status,200);
 assert.equal(f.state().facts.visits[0]?.status,"cancelled");
 assert.equal(f.state().facts.visits[0]?.history.at(-1)?.time,"14:30");
 assert.equal(f.state().intents.at(-1)?.action,"remove_slot");
});
test("HTTP boundary rejects legacy payloads, guessed visits, untrusted identity, recipient fields, token and foreign origin",async()=>{
 sessionEnv();const cookie=JOBS_COOKIE+"="+await signJobsSession(staff),f=fixture();
 const add=cmd({kind:"add",visitId:"v1",itemIds:["repair"]},"add",0);
 for(const [body,c,o,status] of [
  [add,"",undefined,401],[add,cookie,"https://outside.example.test",403],
  [{...add,mode:"legacy"},cookie,undefined,400],[{...add,token:"legacy-link"},cookie,undefined,400],
  [{...add,orgId:"foreign"},cookie,undefined,400],[{...add,actorId:"admin"},cookie,undefined,400],
  [{...add,recipient:"victim@example.test"},cookie,undefined,400],[{...add,notify:true},cookie,undefined,400],
  [{...add,business:"emporo"},cookie,undefined,403],
  [{...add,jobId:"wrong-job"},cookie,undefined,403],
  [{...add,change:{kind:"cancel",visitId:"",expectedVisitRevision:0,reason:"x"}},cookie,undefined,400],
  [{...add,change:{kind:"reschedule",visitId:"v1",expectedVisitRevision:0,reason:"x",date:"2027-01-02",time:"25:00",agreed:true}},cookie,undefined,400],
 ] as [unknown,string,string|undefined,number][])assert.equal((await f.post(request(body,c,o))).status,status);
 assert.equal((await f.post(request(add,cookie,""))).status,403);
 assert.equal((await f.post(request({...add,change:{kind:"reschedule",visitId:"v1",expectedVisitRevision:0,reason:"x",date:"2027-01-02",time:"14:30",agreed:true}},cookie))).status,400);
 assert.equal(f.state().receipts.length,0);
});
