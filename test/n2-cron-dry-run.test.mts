import test,{mock} from "node:test";
import assert from "node:assert/strict";
import {testBranchId} from "@/lib/platform/automations/types";
const sqlCalls:string[]=[];
const secret="synthetic-preview-cron-secret";
let failPreview=false;
mock.module("@neondatabase/serverless",{namedExports:{neonConfig:{},Pool:class {constructor(){throw Error("unexpected pooled DB")}},neon:()=>({query:async(text:string)=>{
 sqlCalls.push(text);
 if(text.includes("to_regclass('platform.job_source_authority')"))return [{authority:false,aliases:false,audit:false,historical:false,ledger:true,holds:false,db:"neondb",host:"192.0.2.1",branch:testBranchId,project:"holy-heart-67062063",endpoint:"ep-floral-hill-a7fyjkwf"}];
 if(text.includes("neon.branch_id"))return [{branch:testBranchId}];
 if(text.includes("n2_authority_registry[.]sql"))return [{n:0}];
 if(failPreview&&text.includes("pat_alert_seed"))throw Error("fixture source missing");
 return [];
}})}});
mock.module("next/server.js",{namedExports:{connection:async()=>{}}});
test("actual chase and pre-visit dry-run routes authenticate and execute SELECT-only, no migration/seed/send",async()=>{
 const old={secret:process.env.CRON_SECRET,url:process.env.PLATFORM_DATABASE_URL,required:process.env.PLATFORM_N2_AUTHORITY_REQUIRED};
 process.env.CRON_SECRET=secret;process.env.PLATFORM_DATABASE_URL="postgres://example.invalid/platform-shadow";delete process.env.PLATFORM_N2_AUTHORITY_REQUIRED;
 try{
  const chase=await import("@/app/api/platform/chase/check/route");
  const visit=await import("@/app/api/platform/visit-alert/route");
  for(const [name,handler] of [["chase",chase.GET],["visit",visit.GET]] as const){
    sqlCalls.length=0;
    const denied=await handler(new Request("https://example.invalid/"+name+"?dryRun=1"));assert.equal(denied.status,401);assert.equal(sqlCalls.length,0);
    const request=()=>new Request("https://example.invalid/"+name+"?dryRun=1",{headers:{authorization:"Bearer "+secret}});
    const res=await handler(request());assert.equal(res.status,200);assert.equal((await res.json()).dryRun,true);
    assert.ok(sqlCalls.length>=4);assert.ok(sqlCalls.every(s=>/^\s*SELECT\b/i.test(s)));
    failPreview=true;
    const failed=await handler(request());assert.equal(failed.status,500);assert.equal((await failed.json()).ok,false);
    assert.ok(sqlCalls.every(s=>/^\s*SELECT\b/i.test(s)));
    failPreview=false;
  }
 }finally{failPreview=false;for(const [key,val] of [["CRON_SECRET",old.secret],["PLATFORM_DATABASE_URL",old.url],["PLATFORM_N2_AUTHORITY_REQUIRED",old.required]] as const)if(val===undefined)delete process.env[key];else process.env[key]=val;}
});
