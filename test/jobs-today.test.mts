import assert from "node:assert/strict";
import test from "node:test";

import { isJobsTodayTest, jobsTodayEnabled, orderTodayJobs, scheduledCoversToday, todayJobsFromRows, type TodayRow } from "@/lib/jobs-app/jobs-today";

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
