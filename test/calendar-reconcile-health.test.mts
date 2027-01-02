import assert from "node:assert/strict";
import test from "node:test";
import { calendarReconcileHealth } from "@/lib/platform/calendar/reconcile-health";
import { reconcileRealCalendars, type CalendarReconcile } from "@/lib/platform/calendar/reconcile";
import type { Query } from "@/lib/jobs/queries";
import { testBranchId } from "@/lib/platform/automations/types";

function baseline(patch: Partial<CalendarReconcile> = {}): CalendarReconcile {
  return { dryRun: false, wrote: false, wouldCreate: 0, wouldUpdate: 0, wouldClaim: 0, created: 0, updated: 0, claimed: 0, items: [], testJobs: [], notionFailures: [], writeEnabled: true, failedWrites: 0, skippedWrites: 0, ...patch };
}
test("health is explicit and distinguishes intentional holds, no work, disabled and dry run from errors", () => {
  assert.deepEqual(calendarReconcileHealth(null), {ok:false,status:"unavailable"});
  assert.equal(calendarReconcileHealth(baseline({historicalHolds:1})).status,"complete");
  assert.equal(calendarReconcileHealth(baseline({dryRun:true,writeEnabled:false,wouldUpdate:1})).status,"preview");
  assert.equal(calendarReconcileHealth(baseline({writeEnabled:false,wouldUpdate:1,skippedWrites:1})).status,"disabled");
  assert.equal(calendarReconcileHealth(baseline({wouldUpdate:1,updated:1})).ok,true);
  for (const patch of [{wouldUpdate:1,failedWrites:1},{wouldUpdate:1,skippedWrites:1},{wouldUpdate:1},{wouldUpdate:1,updated:1,notionFailures:[{jobId:"private",address:"private",eventId:"private",reason:"private"}]}]) {
    const health=calendarReconcileHealth(baseline(patch)); assert.equal(health.ok,false); assert.equal(health.status,"incomplete"); assert.doesNotMatch(JSON.stringify(health),/private/);
  }
});
test("real reconciliation records failed and skipped Google writes instead of hiding them", async () => {
  const now=new Date("2026-12-08T00:00:00.000Z"), row={notion_id:"fixture-job",business:"emoro",address:"1 Fixture Road",scheduled_at:"2026-12-09T09:00:00+11:00",priority:"",google_calendar_event_id:"evt-kept",phones:"0411111111",names:"Fixture"};
  let sqlWrites=0, providerCalls=0;
  const query=(async (sql:string)=>{ if(sql.includes("n.nspname='workflow_rel' AND c.relname='receipt'"))return [{columns:0,receipt:false}]; if(sql.startsWith("UPDATE"))sqlWrites++; return sql.includes("FROM platform.jobs")?[row]:[]; }) as Query;
  const env:NodeJS.ProcessEnv={NODE_ENV:"test",PLATFORM_REAL_CALENDAR:"1",CALENDAR_SYNC_ENABLED:"1",GOOGLE_CALENDAR_CLIENT_ID:"synthetic",GOOGLE_CALENDAR_CLIENT_SECRET:"synthetic",GOOGLE_CALENDAR_REFRESH_TOKEN:"synthetic"};
  const failed=await reconcileRealCalendars({branch:testBranchId,query,now,env,dryRun:false,fetchImpl:async()=>{providerCalls++;return new Response(null,{status:503});}});
  assert.equal(failed.failedWrites,1); assert.equal(calendarReconcileHealth(failed).ok,false); assert.equal(sqlWrites,0); assert.equal(providerCalls,1);
  const skipped=await reconcileRealCalendars({branch:testBranchId,query,now,env:{NODE_ENV:"test",PLATFORM_REAL_CALENDAR:"1",CALENDAR_SYNC_ENABLED:"1"},dryRun:false,fetchImpl:async()=>{throw Error("not expected");}});
  assert.equal(skipped.skippedWrites,1); assert.equal(calendarReconcileHealth(skipped).ok,false); assert.equal(sqlWrites,0);
});

test("the actual cron bridge returns 503 on thrown or incomplete reconciliation without scheduling retries", async t => {
  const keys=["CRON_SECRET","PLATFORM_DATABASE_URL","PLATFORM_NEON_ONLY","PLATFORM_NOTION_EXIT_GUARD_ENABLED","PLATFORM_CALENDAR_RECONCILE_INDEPENDENT"];
  const saved=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  let mode:"throw"|"failed"|"clean"="throw", calls=0;
  try {
    Object.assign(process.env,{CRON_SECRET:"synthetic-very-long-secret",PLATFORM_DATABASE_URL:"postgres://fixture@localhost/fixture",PLATFORM_NEON_ONLY:"1",PLATFORM_NOTION_EXIT_GUARD_ENABLED:"1"});
    delete process.env.PLATFORM_CALENDAR_RECONCILE_INDEPENDENT;
    t.mock.module("next/server.js",{namedExports:{connection:async()=>{}}});
    t.mock.module(new URL("../src/lib/platform/neon-query.ts",import.meta.url).href,{namedExports:{createNeonQuery:()=>async()=>[{branch:testBranchId}]}});
    t.mock.module(new URL("../src/lib/platform/calendar/reconcile.ts",import.meta.url).href,{namedExports:{reconcileRealCalendars:async()=>{calls++;if(mode==="throw")throw Error("private fixture");return mode==="failed"?baseline({wouldUpdate:1,failedWrites:1}):baseline();}}});
    const {POST}=await import("@/app/api/platform/sync/route");
    const request=()=>new Request("http://localhost/api/platform/sync",{method:"POST",headers:{authorization:"Bearer synthetic-very-long-secret"},body:JSON.stringify({dryRun:true})});
    const failed=await POST(request());assert.equal(failed.status,503);const failure=await failed.json();assert.equal(failure.calendarHealth.status,"unavailable");assert.doesNotMatch(JSON.stringify(failure),/private fixture/);
    mode="failed";const incomplete=await POST(request());assert.equal(incomplete.status,503);assert.equal((await incomplete.json()).calendarHealth.failed,1);
    mode="clean";const success=await POST(request());assert.equal(success.status,200);const body=await success.json();assert.equal(body.source,"neon-only");assert.equal(body.calendarHealth.status,"complete");
    assert.equal(calls,3);
    const unauth=await POST(new Request("http://localhost/api/platform/sync",{method:"POST"}));assert.equal(unauth.status,401);assert.equal(calls,3);
  } finally { for(const k of keys){if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k];} }
});
