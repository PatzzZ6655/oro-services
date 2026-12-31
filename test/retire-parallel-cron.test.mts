import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { mock } from "node:test";
import { testBranchId } from "@/lib/platform/automations/types";

const calls: string[] = [];
let feedbackCalls = 0;
let dbBranch = testBranchId;
mock.module("@neondatabase/serverless", { namedExports: { neonConfig:{},Pool:class{constructor(){throw Error("unexpected pooled database")}}, neon: () => ({ query: async (sql: string) => {
  calls.push(sql);
  if (sql.includes("neon.branch_id")) return [{ branch: dbBranch }];
  throw new Error("unexpected SQL for feedback-only route");
} }) } });
mock.module("next/server.js", { namedExports: { connection: async () => {} } });
mock.module(new URL("../src/lib/platform/feedback/telegram-live.ts", import.meta.url).href, { namedExports: {
  nagFollowAlerts: async () => { feedbackCalls++; return { sent: 0, reason: "fixture" }; }
} });

test("daily cron keeps its schedule and runs only independently guarded feedback nag; retired route performs zero operations", async t => {
  const cron = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  assert.deepEqual(cron.crons, [{path:"/api/platform/chase/check?feedback=1",schedule:"0 7 * * *"}]);
  const keys = ["CRON_SECRET", "PLATFORM_DATABASE_URL", "PLATFORM_NEON_ONLY"] as const;
  const before = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.CRON_SECRET = "fixture-cron-secret";
  process.env.PLATFORM_DATABASE_URL = "postgres://example.invalid/platform-shadow";
  process.env.PLATFORM_NEON_ONLY = "1";
  const req = (path: string, auth = true) => new Request("https://example.invalid" + path, {headers:auth?{authorization:"Bearer fixture-cron-secret"}:{}});
  t.mock.timers.enable({apis:["Date"], now: Date.parse("2026-12-31T07:36:00Z")});
  try {
    const old = await import("@/app/api/platform/parallel-import/route");
    const chase = await import("@/app/api/platform/chase/check/route");
    assert.equal((await old.GET(req("/api/platform/parallel-import?report=1",false))).status,401);
    assert.equal((await old.GET(req("/api/platform/parallel-import?report=1"))).status,410);
    assert.equal(calls.length,0);
    assert.equal((await chase.GET(req("/api/platform/chase/check?feedback=1", false))).status,401);
    assert.equal(calls.length,0);
    const preview=await chase.GET(req("/api/platform/chase/check?feedback=1&dryRun=1"));
    assert.equal(preview.status,200);assert.equal((await preview.json()).dryRun,true);
    assert.equal(feedbackCalls,0);assert.ok(calls.every(sql=>/^\s*SELECT\b/i.test(sql)));
    const result=await chase.GET(req("/api/platform/chase/check?feedback=1"));
    assert.equal(result.status,200);assert.equal((await result.json()).mode,"feedback_only");assert.equal(feedbackCalls,1);
    assert.ok(calls.every(sql=>/^\s*SELECT\b/i.test(sql)));
    dbBranch = "fixture-other-branch";
    assert.equal((await chase.GET(req("/api/platform/chase/check?feedback=1"))).status,500);
    assert.equal(feedbackCalls,1);
    dbBranch=testBranchId;
    t.mock.timers.setTime(Date.parse("2026-12-31T12:00:00Z"));
    const quiet=await chase.GET(req("/api/platform/chase/check?feedback=1"));
    assert.equal(quiet.status,200);assert.equal((await quiet.json()).skipped,true);assert.equal(feedbackCalls,1);
  } finally {
    t.mock.timers.reset();
    for(const key of keys) { if(before[key]===undefined)delete process.env[key];else process.env[key]=before[key]; }
  }
});
