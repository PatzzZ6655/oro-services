import test from "node:test";
import assert from "node:assert/strict";
import {JOBS_COOKIE,signJobsSession} from "@/lib/jobs-app/session";

test("authenticated workbench match choice and reopen routes validate scope without executing business actions",async t=>{
 const calls:{action:string;input:Record<string,unknown>}[]=[];
 const url=(path:string)=>new URL("../src/lib/platform/workbench/a12/"+path,import.meta.url).href;
 const keys=["JOBS_ALLOWED_EMAILS","JOBS_SESSION_SECRET","PLATFORM_WORKBENCH_PERSISTENCE_ENABLED"] as const;
 const original=keys.map(k=>process.env[k]);
 try{
  process.env.JOBS_ALLOWED_EMAILS="fixture@example.test";process.env.JOBS_SESSION_SECRET="synthetic-session-test-secret-1234";process.env.PLATFORM_WORKBENCH_PERSISTENCE_ENABLED="1";
  t.mock.module(url("runtime.ts"),{namedExports:{openA12Query:async()=>async(sql:string)=>sql.includes("n.nspname='workflow_rel' AND c.relname='receipt'")?[{columns:0,receipt:false}]:[]}});
  class A12Conflict extends Error{}
  t.mock.module(url("store.ts"),{namedExports:{
   A12Conflict,reviewA12Item:async()=>{throw Error("not a choice")},acknowledgeA12Unrouted:async()=>{throw Error("not a choice")},
   chooseA12Match:async(_q:unknown,input:Record<string,unknown>)=>{calls.push({action:"choose",input});if(input.jobId==="wrong")throw new A12Conflict();return {revision:2}},
   reopenA12Match:async(_q:unknown,input:Record<string,unknown>)=>{calls.push({action:"reopen",input});return {revision:3}}
  }});
  t.mock.module(url("sync.ts"),{namedExports:{a12Snapshot:(state:unknown)=>state}});
  const {POST}=await import("@/app/jobs/api/workbench/review/route");
  const cookie=`${JOBS_COOKIE}=${encodeURIComponent(await signJobsSession("fixture@example.test"))}`;
  const body={action:"choose_match",revision:1,business:"emoro",idempotencyKey:"fixture-key",evidenceSnapshotHash:"fixture-hash",jobId:"fixture-job"};
  const req=(data:Record<string,unknown>,auth=true,origin="https://www.orosvc.com")=>new Request("https://www.orosvc.com/jobs/api/workbench/review",{method:"POST",headers:{"content-type":"application/json",origin,...(auth?{cookie}:{})},body:JSON.stringify(data)});
  assert.equal((await POST(req(body,false))).status,401);
  assert.equal((await POST(req(body,true,"https://example.invalid"))).status,403);
  assert.equal((await POST(req({...body,jobId:""}))).status,400);
  assert.equal((await POST(req({...body,business:"unknown"}))).status,400);
  assert.equal(calls.length,0);
  const ok=await POST(req(body));assert.equal(ok.status,200);assert.equal((await ok.json()).sent,false);
  assert.deepEqual(calls[0],{action:"choose",input:{revision:1,business:"emoro",idempotencyKey:"fixture-key",evidenceSnapshotHash:"fixture-hash",jobId:"fixture-job"}});
  assert.equal((await POST(req({...body,jobId:null}))).status,200);
  assert.equal((await POST(req({...body,jobId:"wrong"}))).status,409);
  assert.equal((await POST(req({...body,action:"reopen_match",revision:2}))).status,200);
  assert.equal(calls[3]?.action,"reopen");
 }finally{keys.forEach((k,i)=>{if(original[i]===undefined)delete process.env[k];else process.env[k]=original[i]})}
});
