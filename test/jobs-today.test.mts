import assert from "node:assert/strict";
import test from "node:test";

import { combineTodayLists, isJobsTodayTest, jobsTodayEnabled, listJobsToday, orderTodayJobs, scheduledCoversToday, todayJobsFromRows, type TodayRow } from "@/lib/jobs-app/jobs-today";
import type { TodayJob } from "@/lib/jobs-app/types";

const today = "2026-12-09";

function row(extra: Partial<TodayRow> = {}): TodayRow {
  return {
    id: "42f91037-f9ca-8100-a6aa-d3485b787543",
    business: "emoro",
    title: "Test_ 99 Native Test St",
    address: "99 Native Test St, Testville",
    status: "In Progress",
    scheduled_at: "2026-12-09T09:00:00+11:00",
    scheduled_end: "",
    phones: "0430016655",
    ...extra,
  };
}

test("jobs today stays on Make unless the flag is exactly 1", () => {
  assert.equal(jobsTodayEnabled({}), false);
  assert.equal(jobsTodayEnabled({ PLATFORM_NATIVE_JOBS_TODAY: "true" }), false);
  assert.equal(jobsTodayEnabled({ PLATFORM_NATIVE_JOBS_TODAY: "1" }), true);
});

test("a job is included when its scheduled range covers today", () => {
  assert.equal(scheduledCoversToday("2026-12-09T09:00:00+11:00", "", today), true);
  assert.equal(scheduledCoversToday("2026-12-08", "2026-12-10", today), true);
  assert.equal(scheduledCoversToday("2026-12-08T09:00:00+11:00", "", today), false);
  assert.equal(scheduledCoversToday("2026-12-10", "", today), false);
  assert.equal(scheduledCoversToday("2026-11-01", "2026-12-09", today), false);
});

test("only test jobs are listed, closed jobs are left out, and the order is Emoro then earliest start", () => {
  assert.equal(isJobsTodayTest({ title: "Test_ 99 Native Test St", address: "12 Smith St", phones: [] }), true);
  assert.equal(isJobsTodayTest({ title: "Washer", address: "12 Smith St", phones: ["0430016655"] }), true);
  assert.equal(isJobsTodayTest({ title: "Washer", address: "12 Smith St", phones: ["0412345678"] }), false);
  const jobs = todayJobsFromRows([
    row({ id: "real", title: "Washer", address: "12 Smith St", phones: "0412345678", scheduled_at: "2026-12-09T08:00:00+11:00" }),
    row({ id: "late", scheduled_at: "2026-12-09T15:00:00+11:00" }),
    row({ id: "done", status: "Mark as Job Finish" }),
    row({ id: "cancelled", status: "Cancelled" }),
    row({ id: "complete", status: "Complete" }),
    row({ id: "early", scheduled_at: "2026-12-09T08:30:00+11:00" }),
    row({ id: "plumb", business: "emporo", title: "Test_ plumbing", scheduled_at: "2026-12-09T07:00:00+11:00" }),
    row({ id: "span", scheduled_at: "2026-12-08T18:00:00+11:00", scheduled_end: "2026-12-09T12:00:00+11:00" }),
  ], today);
  assert.deepEqual(jobs.map((job) => job.jobId), ["span", "early", "late", "plumb"]);
  assert.equal(jobs.some((job) => job.jobId === "real"), false);
  const ordered = orderTodayJobs(jobs);
  assert.equal(ordered[0]?.business, "emoro");
  assert.equal(ordered.at(-1)?.business, "emporo");
});

function job(extra: Partial<TodayJob> & Pick<TodayJob, "jobId" | "title">): TodayJob {
  return {
    business: "emoro",
    address: "12 Smith St",
    status: "Scheduled",
    scheduled: "2026-12-09T10:00:00+11:00",
    ...extra,
  };
}

test("the combined list keeps Make's real jobs and the copy database's test jobs", () => {
  const jobs = combineTodayLists(
    [
      job({ jobId: "real-late", title: "Washer", scheduled: "2026-12-09T16:00:00+11:00" }),
      job({ jobId: "real-early", title: "Tap", scheduled: "2026-12-09T08:00:00+11:00" }),
      job({ jobId: "make-test", title: "Test_ leftover", scheduled: "2026-12-09T07:00:00+11:00" }),
      job({ jobId: "shared", title: "Washer copy", scheduled: "2026-12-09T11:00:00+11:00" }),
      job({ jobId: "plumb-real", business: "emporo", title: "Hot water", scheduled: "2026-12-09T06:00:00+11:00" }),
    ],
    [
      job({ jobId: "shared", title: "Test_ shared", scheduled: "2026-12-09T09:00:00+11:00" }),
      job({ jobId: "native-plumb", business: "emporo", title: "Test_ plumbing", scheduled: "2026-12-09T12:00:00+11:00" }),
    ],
  );
  assert.deepEqual(jobs.map((item) => item.jobId), ["real-early", "shared", "real-late", "plumb-real", "native-plumb"]);
  assert.equal(jobs.some((item) => item.jobId === "make-test"), false);
  assert.equal(jobs.find((item) => item.jobId === "shared")?.title, "Test_ shared");
});

test("a Make failure still returns the native test jobs and the existing error note", async () => {
  const listed = await listJobsToday(new Date("2026-12-09T00:00:00+11:00"), {
    native: async () => ({ status: 200, body: { ok: true, date: today, jobs: [job({ jobId: "native", title: "Test_ 99 Native Test St" })] } }),
    make: async () => ({ status: 502, body: { ok: false, error: "upstream", message: "The server did not reply. Try again." } }),
  });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.ok, true);
  if (!listed.body.ok) return;
  assert.deepEqual(listed.body.jobs.map((item) => item.jobId), ["native"]);
  assert.equal(listed.body.message, "The server did not reply. Try again.");
});

test("a thrown Make call does not drop the native test jobs", async () => {
  const listed = await listJobsToday(new Date("2026-12-09T00:00:00+11:00"), {
    native: async () => ({ status: 200, body: { ok: true, date: today, jobs: [job({ jobId: "native", title: "Test_ 99 Native Test St" })] } }),
    make: async () => {
      throw new Error("make down");
    },
  });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.ok, true);
  if (!listed.body.ok) return;
  assert.deepEqual(listed.body.jobs.map((item) => item.jobId), ["native"]);
  assert.equal(listed.body.message, "The server did not reply. Try again.");
});

test("both lists failing returns the Make error without throwing", async () => {
  const listed = await listJobsToday(new Date("2026-12-09T00:00:00+11:00"), {
    native: async () => ({ status: 503, body: { ok: false, error: "upstream", message: "The test database is not connected." } }),
    make: async () => ({ status: 502, body: { ok: false, error: "upstream", message: "The server did not reply. Try again." } }),
  });
  assert.equal(listed.status, 502);
  assert.equal(listed.body.ok, false);
  if (listed.body.ok) return;
  assert.equal(listed.body.message, "The server did not reply. Try again.");
});
