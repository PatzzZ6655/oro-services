import test from "node:test";
import assert from "node:assert/strict";
import {signedCallback} from "@/lib/job-status/chase";
import * as chaseStore from "@/lib/job-status/chase-store";
import type {Query} from "@/lib/jobs/queries";
const secret="synthetic-webhook-secret-only",id="ab".repeat(8),job="a".repeat(32);
test("authenticated held Telegram chase/key/wait callbacks retain review identity and retry instead of false 200",async t=>{
 const saved={...process.env};const originalFetch=globalThis.fetch;let held=true,provider=0,writes=0,reads=0,observations:{flow:string;eventIdentity:string}[]=[];
 const query:Query=async(sql)=>{if(/^\s*SELECT/i.test(sql)){reads++;return [{job_id:job,business:"emoro",status_raw:"Quoting",flow:"collect",address:"Synthetic",step:1,status_snapshot:"Quoting"}] as never[]}writes++;return []};
 t.mock.module(new URL("../src/lib/platform/cutover/n2-automation.ts",import.meta.url).href,{namedExports:{openN2AutomationGuard:async(_q:Query,_env:object,_fixture:boolean,capture:boolean)=>{assert.equal(capture,true);return async(j:string,o:{flow:string;eventIdentity:string})=>{assert.equal(j,job);if(held)observations.push(o);return held}},reportN2AutomationHolds:()=>({}),n2ObservationTime:()=>null}});
 t.mock.module(new URL("../src/lib/job-status/chase-store.ts",import.meta.url).href,{namedExports:{...chaseStore,openChaseQuery:async()=>({query})}});
 t.mock.module("next/server.js",{namedExports:{connection:async()=>{}}});
 process.env.CHASE_REMINDERS_ENABLED="1";process.env.TELEGRAM_BOT_TOKEN="synthetic-bot";process.env.TELEGRAM_ALERT_CHAT_ID="99";process.env.TELEGRAM_WEBHOOK_SECRET=secret;
 globalThis.fetch=async()=>{provider++;return Response.json({ok:true})};
 try{
  const {POST}=await import("@/app/api/telegram/webhook/route");
  const req=(prefix:string,chat=99,authorized=true)=>new Request("https://example.test/api/telegram/webhook",{method:"POST",headers:{"content-type":"application/json","x-telegram-bot-api-secret-token":authorized?secret:"bad"},body:JSON.stringify({callback_query:{id:"fixture-tap-"+prefix,data:signedCallback(prefix,id,secret),message:{chat:{id:chat},message_id:1,text:"Synthetic"}}})});
  assert.equal((await POST(req("kw",99,false))).status,401);assert.equal(reads,0);
  for(const prefix of ["kw","ky","cr"]){const res=await POST(req(prefix));assert.equal(res.status,503);}
  assert.equal(writes,0);assert.equal(provider,0);assert.equal(observations.length,3);assert.deepEqual(observations.map(o=>o.flow),["chase","keys","chase"]);
  const first=observations[0].eventIdentity;assert.equal((await POST(req("kw"))).status,503);assert.equal(observations[3].eventIdentity,first);
  await POST(req("kw",100));assert.equal(observations.length,4);assert.equal(writes,0);
  held=false;assert.equal((await POST(req("kc"))).status,200);assert.equal(observations.length,4);assert.ok(provider>0);
 }finally{globalThis.fetch=originalFetch;for(const k of ["CHASE_REMINDERS_ENABLED","TELEGRAM_BOT_TOKEN","TELEGRAM_ALERT_CHAT_ID","TELEGRAM_WEBHOOK_SECRET"]){if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k]}}
});
