import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { leaveNeedsServerVisit, pickOpenDeparture, type OpenDeparture } from "@/lib/jobs-app/open-departure";
import { leaveVisitState, plainJobId, sameJobId, visitDepartedLabel, visitDepartedToday } from "@/lib/jobs-app/visit";

const now = new Date("2026-12-05T20:00:00.000Z");
const today = "2026-12-05T14:00:00.000Z";
const yesterday = "2026-12-04T14:00:00.000Z";

test("a departure is today only on the Melbourne calendar day", () => {
  assert.equal(visitDepartedToday(today, now), true);
  assert.equal(visitDepartedToday(yesterday, now), false);
  assert.equal(visitDepartedToday("", now), false);
  assert.equal(visitDepartedToday("not-a-date", now), false);
  assert.match(visitDepartedLabel(yesterday), /5 Dec 2026/);
  assert.equal(visitDepartedLabel(""), "an earlier day");
});

test("leave keeps a matching job and refuses a different stored visit", () => {
  const visit = { jobId: "abc-def-123", departedAt: today, title: "Jane_Unit 2/7 Ronald Av, Bulleen_Backyard Tile" };
  assert.equal(plainJobId(visit.jobId), "abcdef123");
  assert.equal(sameJobId("abc-def-123", "abcdef123"), true);
  assert.equal(sameJobId("abc-def-123", "zzz"), false);
  assert.equal(leaveVisitState({ visit, requestedJob: "", continuedStale: false, now }), "checklist");
  assert.equal(leaveVisitState({ visit, requestedJob: "abcdef123", continuedStale: false, now }), "checklist");
  assert.equal(leaveVisitState({ visit, requestedJob: "abc-def-123", continuedStale: false, now }), "checklist");
  assert.equal(leaveVisitState({ visit: { ...visit, departedAt: yesterday }, requestedJob: "", continuedStale: false, now }), "stale");
  assert.equal(leaveVisitState({ visit: { ...visit, departedAt: yesterday }, requestedJob: "abcdef123", continuedStale: true, now }), "checklist");
  assert.equal(leaveVisitState({ visit, requestedJob: "other-job", continuedStale: true, now }), "mismatch");
  assert.equal(leaveVisitState({ visit: null, requestedJob: "abcdef123", continuedStale: false, now }), "none");
});

test("leave uses a stored visit, a server departure, or neither", () => {
  const local = { jobId: "job-1", departedAt: today };
  assert.equal(leaveNeedsServerVisit(local, ""), false);
  assert.equal(leaveNeedsServerVisit(local, "job-1"), false);
  assert.equal(leaveNeedsServerVisit(null, "job-1"), true);
  assert.equal(leaveNeedsServerVisit(local, "other"), true);
  const open: OpenDeparture = { business: "emoro", jobId: "job-1", title: "9 Para St", address: "9 Para St, Balwyn", departedAt: today };
  const older: OpenDeparture = { ...open, jobId: "job-2", title: "Older", departedAt: yesterday };
  assert.equal(pickOpenDeparture([open], { jobId: "job-1", now })?.title, "9 Para St");
  assert.equal(pickOpenDeparture([older, open], { now })?.jobId, "job-1");
  assert.equal(pickOpenDeparture([older], { now }), null);
  assert.equal(pickOpenDeparture([], { jobId: "job-1", now }), null);
  assert.equal(pickOpenDeparture([open], { jobId: "missing", now }), null);
});

test("leave and the home card can switch or clear without submitting", () => {
  const leave = readFileSync(new URL("../src/components/jobs/leave-screen.tsx", import.meta.url), "utf8");
  const home = readFileSync(new URL("../src/components/jobs/home-screen.tsx", import.meta.url), "utf8");
  const shared = readFileSync(new URL("../src/components/jobs/visit-switch.tsx", import.meta.url), "utf8");
  assert.match(shared, /Not this job \/ Switch job/);
  assert.match(shared, /Clear this departure/);
  assert.match(shared, /href="\/jobs\/depart"/);
  assert.match(leave, /VisitSwitch/);
  assert.match(home, /VisitSwitch/);
  assert.match(leave, /You still have an open visit from/);
  assert.match(leave, /leaveVisitState/);
  assert.match(leave, /\/jobs\/api\/leave\/open/);
  assert.match(leave, /saveVisit\(body\.visit\)/);
  assert.match(leave, /leaveNeedsServerVisit/);
  assert.match(leave, /useSearchParams\(\)\.get\("job"\)/);
  assert.match(leave, /function clearDeparture\(\) \{\s*clearVisit\(\);\s*clearStoredLeaveDraft\(\);/);
  assert.match(home, /function clearDeparture\(\) \{\s*clearVisit\(\);\s*clearStoredLeaveDraft\(\);/);
  const clear = leave.slice(leave.indexOf("function clearDeparture"), leave.indexOf("function leaveDone"));
  assert.equal(clear.includes("postJobsForm"), false);
  assert.equal(clear.includes("invoiceDraftKey"), false);
  assert.match(leave, /Create Tax Invoice/);
  assert.match(leave, /Skip/);
});
