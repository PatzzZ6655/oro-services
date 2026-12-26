import assert from "node:assert/strict";
import test from "node:test";
import { createCalendarAdapter, type CalendarReadClient } from "@/lib/platform/workbench/connectors/calendar-adapter";
import { createGmailAdapter, type GmailReadClient } from "@/lib/platform/workbench/connectors/gmail-adapter";
import { readPlatformWorkbench } from "@/lib/platform/workbench/connectors/platform-reader";
import { listWorkbenchCursors, readWorkbenchCursor, resetWorkbenchCursorStore } from "@/lib/platform/workbench/cursor-store";
import { resetWorkbenchSyncState, runWorkbenchSync } from "@/lib/platform/workbench/sync";
import { sampleWorkbenchJobs } from "@/lib/platform/workbench/sample";
import type { Query } from "@/lib/jobs/queries";

function reset() {
  resetWorkbenchCursorStore();
  resetWorkbenchSyncState();
}

const gmailOk: GmailReadClient = {
  configured: true,
  async listWindow() {
    return [
      {
        id: "msg-booked-claim",
        threadId: "thread-emporo-booked",
        from: "agency@example.com",
        to: "info.emporo@orosvc.com",
        subject: "EMP-2002 visit booked",
        snippet: "The visit is booked for tomorrow morning.",
        body: "Please treat this as booked.",
        occurredAt: "2026-12-26T01:00:00.000Z",
      },
      {
        id: "msg-ambiguous-smith",
        threadId: "",
        from: "agency@example.com",
        to: "info.emoro@orosvc.com",
        subject: "Quote follow-up for 5 Smith St, Collingwood VIC 3066",
        snippet: "No work order number.",
        body: "Please quote 5 Smith St.",
        occurredAt: "2026-12-25T22:00:00.000Z",
      },
    ];
  },
};

const calendarOk: CalendarReadClient = {
  configured: true,
  async listWindow() {
    return [
      {
        id: "cal-emoro-urgent",
        status: "confirmed",
        summary: "Emoro urgent leak visit",
        location: "12 River St, Richmond",
        start: "2026-12-26T09:00:00+11:00",
        business: "emoro" as const,
      },
    ];
  },
};

test("platform reader falls back to sample data when the database is unset", async () => {
  const result = await readPlatformWorkbench({ env: {} });
  assert.equal(result.mode, "sample");
  assert.equal(result.writesDatabase, false);
  assert.equal(result.jobs.length > 0, true);
});

test("platform reader stays read-only and reports stale when jobs cannot be read", async () => {
  const query: Query = async (text) => {
    if (/to_regclass/i.test(text)) return [{ exists: true }] as never[];
    throw new Error("jobs unavailable");
  };
  const result = await readPlatformWorkbench({ query, env: { PLATFORM_DATABASE_URL: "postgres://example" } });
  assert.equal(result.mode, "stale");
  assert.equal(result.dataStale, true);
  assert.equal(result.writesDatabase, false);
});

test("sync cursors advance only after a clean fetch and reconciliation", async () => {
  reset();
  const first = await runWorkbenchSync({
    now: "2026-12-26T02:15:00.000Z",
    gmailClient: gmailOk,
    calendarClient: calendarOk,
    query: null,
  });
  assert.equal(first.writesDatabase, false);
  assert.equal(first.writesExternal, false);
  const gmail = readWorkbenchCursor("gmail", "emoro");
  assert.equal(gmail?.lastSuccessAt, "2026-12-26T02:15:00.000Z");
  assert.equal(gmail?.windowEnd, "2026-12-26T02:15:00.000Z");
  assert.equal(gmail?.status, "healthy");
});

test("a Gmail failure preserves the old Gmail cursor and keeps Calendar results", async () => {
  reset();
  await runWorkbenchSync({
    now: "2026-12-26T02:15:00.000Z",
    gmailClient: gmailOk,
    calendarClient: calendarOk,
  });
  const before = readWorkbenchCursor("gmail", "emporo");
  assert.ok(before?.lastSuccessAt);

  const failed = await runWorkbenchSync({
    now: "2026-12-26T03:00:00.000Z",
    gmailClient: {
      configured: true,
      async listWindow() {
        throw new Error("gmail down");
      },
    },
    calendarClient: {
      configured: true,
      async listWindow() {
        return [
          {
            id: "cal-emoro-urgent",
            status: "confirmed",
            summary: "Emoro urgent leak visit",
            location: "12 River St, Richmond",
            start: "2026-12-26T09:00:00+11:00",
            business: "emoro",
          },
          {
            id: "cal-new-visit",
            status: "confirmed",
            summary: "New visit",
            location: "8 Bridge Rd, Richmond",
            start: "2026-12-26T15:00:00+11:00",
            business: "emoro",
          },
        ];
      },
    },
  });

  const after = readWorkbenchCursor("gmail", "emporo");
  assert.equal(after?.windowEnd, before?.windowEnd);
  assert.equal(after?.lastSuccessAt, before?.lastSuccessAt);
  assert.equal(after?.status, "error");
  assert.match(after?.lastError ?? "", /gmail down/);
  assert.equal(failed.dataStale, true);
  assert.equal(failed.snapshot.activity.events.some((event) => event.summary.includes("New visit") || event.summary.includes("Calendar visit added")), true);
  assert.equal(readWorkbenchCursor("calendar", "emoro")?.lastSuccessAt, "2026-12-26T03:00:00.000Z");
});

test("read-only reconciliation keeps ambiguous matches manual and flags booking_unverified", async () => {
  reset();
  const result = await runWorkbenchSync({
    now: "2026-12-26T02:15:00.000Z",
    gmailAdapter: createGmailAdapter({ business: "all", client: gmailOk }),
    calendarAdapter: createCalendarAdapter({
      business: "all",
      client: calendarOk,
      knownVisits: sampleWorkbenchJobs().flatMap((job) => job.calendarEventId
        ? [{ eventId: job.calendarEventId, business: job.business, jobId: job.jobId, start: job.scheduled, address: job.address }]
        : []),
    }),
  });
  assert.equal(result.counts.ambiguous >= 1, true);
  assert.equal(result.snapshot.review.items.some((item) => item.kind === "ambiguous_match"), true);
  assert.equal(result.snapshot.review.items.some((item) => item.kind === "booking_conflict" && item.conflictWarnings.includes("Booking Unverified")), true);
  const booked = result.snapshot.tracker.jobs.find((card) => card.jobId === "job-emporo-booked-claim");
  assert.equal(booked?.status, "Time Confirming");
  assert.equal(booked?.bookingBadge, "unverified");
  assert.equal(result.snapshot.review.items.every((item) => item.dryRun === true), true);
  assert.equal(listWorkbenchCursors().length > 0, true);
});

test("preview sync keeps sample evidence when Gmail and Calendar are unconfigured", async () => {
  reset();
  const result = await runWorkbenchSync({ now: "2026-12-26T02:15:00.000Z" });
  assert.equal(result.sourceMode, "sample");
  assert.equal(result.dataStale, true);
  assert.equal(result.snapshot.review.items.some((item) => item.kind === "booking_conflict"), true);
  const booked = result.snapshot.tracker.jobs.find((card) => card.jobId === "job-emporo-booked-claim");
  assert.equal(booked?.bookingBadge, "unverified");
});
