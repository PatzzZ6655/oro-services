import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { leaveNeedsServerVisit, pickOpenDeparture, writeSkippedDeparture, type OpenDeparture } from "@/lib/jobs-app/open-departure";
import { leaveJobChoices, leaveJobHeading } from "@/lib/jobs-app/leave-heading";
import { completionStatusLine } from "@/lib/platform/completion/plan";
import { mergeDepartSkips, type JobStepMarks } from "@/lib/platform/jobs/step-marks";
import type { Query } from "@/lib/jobs/queries";
import { leaveVisitForRequest, leaveVisitState, plainJobId, sameJobId, visitDepartedLabel, visitDepartedToday } from "@/lib/jobs-app/visit";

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
  const visit = { jobId: "abc-def-123", departedAt: today, title: "Fixture_Apartment_Backyard Tile" };
  assert.equal(plainJobId(visit.jobId), "abcdef123");
  assert.equal(sameJobId("abc-def-123", "abcdef123"), true);
  assert.equal(sameJobId("abc-def-123", "zzz"), false);
  assert.equal(leaveVisitState({ visit, requestedJob: "", continuedStale: false, now }), "checklist");
  assert.equal(leaveVisitState({ visit, requestedJob: "abcdef123", continuedStale: false, now }), "checklist");
  assert.equal(leaveVisitState({ visit, requestedJob: "abc-def-123", continuedStale: false, now }), "checklist");
  assert.equal(leaveVisitState({ visit: { ...visit, departedAt: yesterday }, requestedJob: "", continuedStale: false, now }), "stale");
  assert.equal(leaveVisitState({ visit: { ...visit, departedAt: yesterday }, requestedJob: "abcdef123", continuedStale: true, now }), "checklist");
  assert.equal(leaveVisitForRequest(visit, "other-job"), null);
  assert.equal(leaveVisitForRequest(visit, ""), visit);
  assert.equal(leaveVisitState({ visit, requestedJob: "other-job", continuedStale: true, now }), "none");
  assert.equal(leaveVisitState({ visit: null, requestedJob: "abcdef123", continuedStale: false, now }), "none");
});

test("leave uses a stored visit, a server departure, or neither", () => {
  const local = { jobId: "job-1", departedAt: today };
  assert.equal(leaveNeedsServerVisit(local, ""), false);
  assert.equal(leaveNeedsServerVisit(local, "job-1"), false);
  assert.equal(leaveNeedsServerVisit(null, "job-1"), true);
  assert.equal(leaveNeedsServerVisit(local, "other"), true);
  const open: OpenDeparture = { business: "emoro", jobId: "job-1", title: "9 Fictional Road", address: "9 Fictional Road, Example", departedAt: today };
  const older: OpenDeparture = { ...open, jobId: "job-2", title: "Older", departedAt: yesterday };
  assert.equal(pickOpenDeparture([open], { jobId: "job-1", now })?.title, "9 Fictional Road");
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
  assert.match(leave, /LeaveJobHeader/);
  assert.match(leave, /leaveSwitchLabel|onSwitch/);
  const header = readFileSync(new URL("../src/components/jobs/leave-job-header.tsx", import.meta.url), "utf8");
  assert.match(header, /leaveSwitchLabel/);
  assert.match(header, /leaveSwitch/);
  assert.match(header, /\/jobs\/leave\?job=/);
  assert.equal(header.includes("clearVisit"), false);
  assert.equal(header.includes("postJobs"), false);
  assert.match(leave, /LeaveJobPicker/);
  assert.match(leave, /completionLine/);
  const open = readFileSync(new URL("../src/app/jobs/api/leave/open/route.ts", import.meta.url), "utf8");
  assert.match(open, /linkNow: false/);
  assert.match(open, /attachSkippedPhotoFolder/);
  assert.match(leave, /useSearchParams\(\)\.get\("job"\)/);
  assert.match(leave, /function clearDeparture\(\) \{[\s\S]*?clearVisitIfMatches\(target\);\s*clearStoredLeaveDraft\(target, initialVisit.current\);/);
  assert.match(home, /function clearDeparture\(\) \{\s*clearVisitIfMatches\(visit\);\s*clearStoredLeaveDraft\(visit, visit\);/);
  const clear = leave.slice(leave.indexOf("function clearDeparture"), leave.indexOf("function leaveDone"));
  assert.equal(clear.includes("postJobsForm"), false);
  assert.equal(clear.includes("invoiceDraftKey"), false);
  assert.match(leave, /Create Tax Invoice/);
  assert.match(leave, /Skip/);
});

test("a stored skip stays successful when the folder step throws, and a retry does not add a second row", async () => {
  const rows = new Map<string, { note: string; visit: string }>();
  let folders = 0;
  const query: Query = async (text, params = []) => {
    if (text.includes("INSERT INTO platform.departures")) {
      const id = String(params[0]);
      const current = rows.get(id);
      if (!current || current.visit === "") rows.set(id, { note: String(params[2]), visit: current?.visit ?? "" });
      return [];
    }
    if (text.includes("UPDATE platform.jobs") || text.includes("INSERT INTO platform.job_visits")) throw new Error("later step");
    return [];
  };
  const input = { jobId: "job-1", business: "emoro" as const, title: "108 Synthetic Street", address: "108 Synthetic Street", status: "In Progress", departedAt: "2026-12-14T03:00:00+11:00" };
  const first = await writeSkippedDeparture(query, input, async () => {
    folders += 1;
    throw new Error("drive");
  });
  const second = await writeSkippedDeparture(query, input, async () => {
    folders += 1;
    throw new Error("drive");
  });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(rows.size, 1);
  assert.match(rows.get("job-1")?.note ?? "", /"skipped":true/);
  assert.equal(folders, 2);
  assert.equal(leaveJobHeading({ address: "108 Synthetic Street", tenant: "Fixture Person", business: "emoro" }).address, "108 Synthetic Street");
  assert.equal(leaveJobHeading({ address: "108 Synthetic Street", tenant: "Fixture Person", business: "emoro" }).detail, "Fixture · Emoro Building");
  const choices = leaveJobChoices({
    today: "2026-12-14",
    calendar: [{ business: "emoro", jobId: "job-1", title: "Today", address: "108 Synthetic Street", tenant: "", status: "Scheduled", scheduled: "2026-12-14" }],
    jobs: [
      { business: "emoro", jobId: "job-1", title: "Today", address: "108 Synthetic Street", tenant: "Fixture Person", status: "In Progress", scheduled: "2026-12-14" },
      { business: "emoro", jobId: "job-2", title: "Open", address: "9 Fictional Road", tenant: "Barry", status: "In Progress", scheduled: "" },
      { business: "emoro", jobId: "job-3", title: "Quoted", address: "1 Synthetic Street", tenant: "Sam", status: "Quoting", scheduled: "2026-12-01" },
    ],
  });
  assert.deepEqual(choices.map((job) => job.jobId), ["job-1", "job-2"]);
  assert.equal(choices[0]?.tenant, "Fixture Person");
  assert.equal(completionStatusLine("queued", "fixture@example.test"), "Completion email queued for 07:30 to fixture@example.test");
  assert.equal(completionStatusLine("sent", "fixture@example.test"), "Completion email sent to fixture@example.test");
  assert.equal(completionStatusLine("skipped", "fixture@example.test"), "");
  const marks = new Map<string, JobStepMarks>();
  mergeDepartSkips(marks, [{ id: "job-1", departed_at: "2026-12-14T01:00:00.000Z" }]);
  assert.equal(marks.get("job1")?.departSkippedAt, "2026-12-14T01:00:00.000Z");
  marks.set("job1", { ...(marks.get("job1") as JobStepMarks), departSkippedAt: "kept" });
  mergeDepartSkips(marks, [{ id: "job-1", departed_at: "2026-12-14T02:00:00.000Z" }]);
  assert.equal(marks.get("job1")?.departSkippedAt, "kept");
});
