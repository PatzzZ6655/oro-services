import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { listJobsToday, notionTodayPageCap, notionTodayRows } from "@/lib/jobs-app/jobs-today";
import { listTodayDiffs, scheduledMinute, todayDiffs, type TodayDiff } from "@/lib/jobs-app/today-diff";
import type { TodayJob } from "@/lib/jobs-app/types";
import type { Query } from "@/lib/jobs/queries";

function job(extra: Partial<TodayJob> & Pick<TodayJob, "jobId">): TodayJob {
  return { business: "emoro", title: extra.jobId, address: "1 Hopetoun St", status: "Scheduled", scheduled: "2026-12-09T09:00:00+11:00", ...extra };
}

test("differences are missing ids and status or time mismatches", () => {
  assert.equal(scheduledMinute("2026-12-09T09:00:00+11:00"), scheduledMinute("2026-12-09T09:00"));
  const diffs = todayDiffs(
    [job({ jobId: "shared", status: "In Progress", scheduled: "2026-12-09T09:00:00+11:00" }), job({ jobId: "native-only", address: "Unit 3/936 Station St" })],
    [job({ jobId: "shared", status: "Scheduled", scheduled: "2026-12-09T10:00:00+11:00" }), job({ jobId: "make-only", business: "emporo", address: "Unit 4/69 Normanby Rd" })],
  );
  assert.deepEqual(diffs.map((item) => item.kind).sort(), ["only-make", "only-native", "status", "time"]);
  assert.equal(diffs.find((item) => item.kind === "only-native")?.address, "Unit 3/936 Station St");
  assert.equal(diffs.find((item) => item.kind === "only-make")?.address, "Unit 4/69 Normanby Rd");
  assert.equal(diffs.find((item) => item.kind === "status")?.nativeValue, "In Progress");
  assert.equal(diffs.find((item) => item.kind === "time")?.makeValue, "2026-12-09T10:00:00+11:00");
});

test("the real today list stays native, records the shadow, and falls back when native is empty", async () => {
  const recorded: TodayDiff[][] = [];
  const record = async (_day: string, diffs: TodayDiff[]) => {
    recorded.push(diffs);
  };
  const nativeJob = job({ jobId: "native", status: "In Progress" });
  const makeJob = job({ jobId: "native", status: "Scheduled" });
  const shown = await listJobsToday(new Date("2026-12-09T00:00:00+11:00"), {
    includeReal: true,
    record,
    native: async () => ({ status: 200, body: { ok: true, date: "2026-12-09", jobs: [nativeJob] } }),
    make: async () => ({ status: 200, body: { ok: true, date: "2026-12-09", jobs: [makeJob] } }),
  });
  assert.equal(shown.status, 200);
  assert.equal(shown.body.ok, true);
  if (!shown.body.ok) return;
  assert.equal(shown.body.jobs[0]?.status, "In Progress");
  assert.equal(recorded[0]?.some((item) => item.kind === "status"), true);

  const fallback = await listJobsToday(new Date("2026-12-09T00:00:00+11:00"), {
    includeReal: true,
    record,
    native: async () => ({ status: 503, body: { ok: false, error: "upstream", message: "Today's jobs could not be read." } }),
    make: async () => ({ status: 200, body: { ok: true, date: "2026-12-09", jobs: [makeJob] } }),
  });
  assert.equal(fallback.body.ok, true);
  if (!fallback.body.ok) return;
  assert.equal(fallback.body.jobs[0]?.jobId, "native");
  assert.match(fallback.body.message ?? "", /existing list/);
  assert.equal(recorded.at(-1)?.some((item) => item.kind === "fallback"), true);

  const down = await listJobsToday(new Date("2026-12-09T00:00:00+11:00"), {
    includeReal: true,
    record,
    native: async () => ({ status: 503, body: { ok: false, error: "upstream", message: "Today's jobs could not be read." } }),
    make: async () => ({ status: 502, body: { ok: false, error: "upstream", message: "The server did not reply. Try again." } }),
  });
  assert.equal(down.status, 503);
  assert.equal(recorded.at(-1)?.some((item) => item.kind === "shadow-failed"), true);
  assert.equal(recorded.at(-1)?.some((item) => item.kind === "only-native"), false);

  const partial = await listJobsToday(new Date("2026-12-09T00:00:00+11:00"), {
    includeReal: true,
    record,
    native: async () => ({ status: 200, body: { ok: true, date: "2026-12-09", jobs: [job({ jobId: "kept", address: "1 Hopetoun St" })] } }),
    make: async () => ({
      status: 200,
      body: {
        ok: true,
        date: "2026-12-09",
        jobs: [
          job({ jobId: "kept", address: "1 Hopetoun St" }),
          job({ jobId: "make-real", address: "Unit 4/69 Normanby Rd" }),
          job({ jobId: "same-door", address: "1 Hopetoun St" }),
          job({ jobId: "make-test", title: "Test_ leftover", address: "99 Test St" }),
        ],
      },
    }),
  });
  assert.equal(partial.body.ok, true);
  if (!partial.body.ok) return;
  assert.deepEqual(partial.body.jobs.map((item) => item.jobId), ["kept", "make-real"]);
  assert.equal(partial.body.jobs.find((item) => item.jobId === "make-real")?.source, "make");
  assert.equal(partial.body.jobs.some((item) => item.jobId === "make-test" || item.jobId === "same-door"), false);
  assert.equal(recorded.at(-1)?.some((item) => item.kind === "only-make" && item.jobId === "make-real"), true);
});

test("hitting the Notion page cap is logged and the diff route only reads", async () => {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (message?: unknown) => {
    warnings.push(String(message));
  };
  let calls = 0;
  try {
    const result = await notionTodayRows("2026-12-09", (async () => {
      calls += 1;
      return Response.json({ results: [], has_more: true, next_cursor: `page-${calls}` });
    }) as typeof fetch, { NOTION_TOKEN: "token" });
    assert.equal(result.capped, true);
    assert.equal(result.rows.length, 0);
    assert.equal(calls, notionTodayPageCap * 2);
    assert.match(warnings[0] ?? "", /page cap/);
  } finally {
    console.warn = original;
  }
  const texts: string[] = [];
  const rows = await listTodayDiffs((async (text: string) => {
    texts.push(text);
    if (text.startsWith("CREATE")) return [];
    return [{ day: "2026-12-09", kind: "status", business: "emoro", job_id: "job", address: "1 Hopetoun St", native_value: "In Progress", make_value: "Scheduled", at: "2026-12-09T01:00:00.000Z" }];
  }) as Query, 7);
  assert.match(texts[0] ?? "", /CREATE TABLE IF NOT EXISTS platform\.today_diffs/);
  assert.match(texts[1] ?? "", /^SELECT/);
  assert.equal(rows[0]?.kind, "status");
  const route = readFileSync(new URL("../src/app/api/platform/today-diff/route.ts", import.meta.url), "utf8");
  assert.match(route, /Bearer/);
  assert.match(route, /console\.error/);
  assert.equal(/gmail|telegram|sms|make\.com/i.test(route), false);
  assert.equal(route.includes("INSERT"), false);
});
