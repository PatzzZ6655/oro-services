import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import type {Query} from "@/lib/jobs/queries";
import {A12_SCHEDULED_FLAG,allRecentlyHealthy,handleScheduledWorkbenchSync} from "@/lib/platform/workbench/a12/scheduled";
import {A12Conflict} from "@/lib/platform/workbench/a12/store";

const now=new Date("2026-12-31T05:00:00Z");
const secret="synthetic-server-cron-secret";
const env={CRON_SECRET:secret,[A12_SCHEDULED_FLAG]:"1",PLATFORM_WORKBENCH_PERSISTENCE_ENABLED:"1",PLATFORM_NEON_ONLY:"1",PLATFORM_NOTION_EXIT_GUARD_ENABLED:"1"};
const request=(token=secret)=>new Request("https://example.invalid/api/platform/workbench-sync",{method:"POST",headers:{authorization:"Bearer "+token}});
const healthy=(at=new Date(now.getTime()-5*60000).toISOString())=>["platform","gmail","calendar"].flatMap(source=>["emoro","emporo"].map(business=>({source,business,status:"healthy",last_success_at:at,unrouted:"0"})));
function fixture(rows=healthy(),stale=false){
  let opened=0,called=0;
  const query:Query=async<T,>(sql:string,params:unknown[]=[])=>{
    assert.match(sql,/^SELECT c\.source,c\.business,c\.status,c\.last_success_at,.* FROM platform\.workbench_sync_cursors/);
    assert.deepEqual(params,["oro"]);
    return rows as T[];
  };
  const deps={clock:()=>now,open:async()=>{opened++;return query},sync:async(q:Query,at:string)=>{
    called++;assert.equal(q,query);assert.equal(at,now.toISOString());
    return {ok:true as const,dryRun:true as const,liveSend:false as const,writesDatabase:true as const,writesExternal:false as const,dataStale:stale,sourceMode:stale?"stale" as const:"live" as const,
      counts:{matched:3,ambiguous:2,unmatched:1,conflict:0},sources:[{source:"gmail" as const,label:"Gmail",status:stale?"stale" as const:"live" as const,dataStale:stale,lastError:"private fixture diagnostic"}],snapshot:{private:"never returned"},cursors:[{cursorToken:"synthetic-private-token"}]};
  }};
  return {deps,checks:()=>({opened,called})};
}
test("scheduled workbench refuses unauthorized or disabled requests before opening storage",async()=>{
 const f=fixture();
 assert.equal((await handleScheduledWorkbenchSync(request("invalid"),env,f.deps)).status,401);
 assert.equal((await handleScheduledWorkbenchSync(request(),{...env,[A12_SCHEDULED_FLAG]:"0"},f.deps)).status,404);
 assert.equal((await handleScheduledWorkbenchSync(request(),{...env,PLATFORM_NEON_ONLY:"0"},f.deps)).status,503);
 assert.deepEqual(f.checks(),{opened:0,called:0});
});
test("only six distinct healthy recent cursors skip the scheduled evidence read",async()=>{
 assert.equal(allRecentlyHealthy(healthy(),now),true);
 assert.equal(allRecentlyHealthy(healthy(new Date(now.getTime()-10*60000).toISOString()),now),false);
 assert.equal(allRecentlyHealthy(healthy(new Date(now.getTime()+60000).toISOString()),now),false);
 assert.equal(allRecentlyHealthy(healthy().slice(0,5),now),false);
 assert.equal(allRecentlyHealthy(healthy().map(row=>({...row,unrouted:"1"})),now),false);
 assert.equal(allRecentlyHealthy([...healthy().slice(0,5),healthy()[0]!],now),false);
 const result=fixture();const response=await handleScheduledWorkbenchSync(request(),env,result.deps);
 assert.equal(response.status,200);assert.equal((await response.json()).skipped,true);
 assert.deepEqual(result.checks(),{opened:1,called:0});
});
test("stale or absent cursors invoke exactly one existing sync and return sanitized evidence-only counts",async()=>{
 const f=fixture([]);const response=await handleScheduledWorkbenchSync(request(),env,f.deps);
 assert.equal(response.status,200);const body=await response.json();
 assert.deepEqual(f.checks(),{opened:1,called:1});
 assert.equal(body.liveSend,false);assert.equal(body.writesExternal,false);
 assert.deepEqual(body.counts,{matched:3,ambiguous:2,unmatched:1,conflict:0});
 const serialized=JSON.stringify(body);
 assert.doesNotMatch(serialized,/private|cursorToken|snapshot|lastError/);
 assert.equal(response.headers.get("cache-control"),"no-store, private");
});
test("partial source health is not reported as healthy; conflict is not retried",async()=>{
 const f=fixture([],true),response=await handleScheduledWorkbenchSync(request(),env,f.deps);
 assert.equal(response.status,503);assert.equal((await response.json()).ok,false);
 assert.deepEqual(f.checks(),{opened:1,called:1});
 const c=fixture([]);let attempts=0;
 const conflict=await handleScheduledWorkbenchSync(request(),env,{...c.deps,sync:async()=>{attempts++;throw new A12Conflict()}});
 assert.equal(conflict.status,409);assert.equal(attempts,1);
 assert.equal((await conflict.json()).writesDatabase,false);
});
test("server route uses existing evidence-only handler and no schedule is activated by adding code",()=>{
 const route=readFileSync(new URL("../src/app/api/platform/workbench-sync/route.ts",import.meta.url),"utf8");
 const service=readFileSync(new URL("../src/lib/platform/workbench/a12/scheduled.ts",import.meta.url),"utf8");
 assert.match(route,/handleScheduledWorkbenchSync\(request\)/);assert.match(route,/maxDuration=60/);
 assert.match(service,/runA12Sync\(\{query,now,business:"all"\}\)/);
 assert.doesNotMatch(service,/sendGmailMessage|sendSms|sendSlack|reconcileRealCalendars|runCopySync/);
});
