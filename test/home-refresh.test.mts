import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { jobsHomeFetchCache, jobsHomeRefreshLabel, jobsHomeShouldReload, todayActionPolicy } from "@/lib/jobs-app/home-refresh";

test("jobs home refresh skips the first open and reloads when the page is shown again", () => {
  assert.equal(jobsHomeFetchCache, "no-store");
  assert.equal(jobsHomeRefreshLabel(false), "Refresh");
  assert.equal(jobsHomeRefreshLabel(true), "Refreshing…");
  assert.equal(jobsHomeShouldReload({ type: "pageshow", persisted: false }), false);
  assert.equal(jobsHomeShouldReload({ type: "pageshow", persisted: true }), true);
  assert.equal(jobsHomeShouldReload({ type: "visibilitychange", visibilityState: "hidden" }), false);
  assert.equal(jobsHomeShouldReload({ type: "visibilitychange", visibilityState: "visible" }), true);
  assert.equal(jobsHomeShouldReload({ type: "focus", visibilityState: "visible" }), true);
  assert.equal(jobsHomeShouldReload({ type: "focus", visibilityState: "hidden" }), false);
});

test("the jobs home Refresh button reloads live data and keeps the current list on screen", () => {
  const home = readFileSync(new URL("../src/components/jobs/home-screen.tsx", import.meta.url), "utf8");
  const api = readFileSync(new URL("../src/components/jobs/api.ts", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/app/jobs/api/notes/jobs/route.ts", import.meta.url), "utf8");
  const guard = readFileSync(new URL("../src/lib/jobs-app/guard.ts", import.meta.url), "utf8");
  assert.match(home, />To do</);
  assert.match(home, /jobsHomeRefreshLabel\(refreshing\)/);
  assert.match(home, /refreshHome\(\)/);
  assert.match(home, /Refreshing/);
  assert.match(home, /visibilitychange/);
  assert.match(home, /pageshow/);
  assert.match(home, /cache: "no-store"|postJobs/);
  assert.match(home, /introStatus: job\.introEmailStatus/);
  assert.equal(home.includes("setJobs(null)"), false);
  assert.match(api, /cache: "no-store"/);
  assert.match(route, /await connection\(\)/);
  assert.match(guard, /cache-control": "private, no-store"/);
});

test("failed Today refresh permits only fresh work-order read, not cached departure, SMS, or Call in either layout",()=>{
  for(const actionHref of ["/jobs/leave?job=a&business=emoro","/jobs/depart?job=a&business=emoro","/sms?job=a&business=emoro","tel:0400000000"]){
    const input={actionHref,jobId:"a",business:"emoro",lastFetchFailed:true};
    assert.deepEqual(todayActionPolicy(input),{href:"/jobs/job/a?business=emoro&from=today",allowQuickActions:false});
    assert.deepEqual(todayActionPolicy({...input,lastFetchFailed:false}),{href:actionHref,allowQuickActions:true});
    assert.deepEqual(todayActionPolicy({...input,business:"emporo"}),{href:"/jobs/job/a?business=emporo&from=today",allowQuickActions:false});
    assert.equal(todayActionPolicy({...input,business:"unknown"}).href,"/jobs");
  }
  const home=readFileSync(new URL("../src/components/jobs/home-screen.tsx",import.meta.url),"utf8");
  assert.match(home,/todayActionPolicy\(\{ lastFetchFailed: jobsFailed, actionHref: item.href/);
  assert.match(home,/<Link href=\{actions.href\}/);
  assert.match(home,/actions.allowQuickActions \? <details className="mt-2">/);
  assert.match(home,/stale=\{jobsFailed\}/);
});
