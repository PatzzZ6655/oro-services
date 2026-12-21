import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { jobsHomeFetchCache, jobsHomeRefreshLabel, jobsHomeShouldReload } from "@/lib/jobs-app/home-refresh";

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
  assert.match(home, /refreshHome\(true\)/);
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
