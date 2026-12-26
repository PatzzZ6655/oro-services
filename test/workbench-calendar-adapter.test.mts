import assert from "node:assert/strict";
import test from "node:test";
import {
  createCalendarAdapter,
  diffCalendarEvents,
  type CalendarRawEvent,
  type CalendarReadClient,
} from "@/lib/platform/workbench/connectors/calendar-adapter";

const window = {
  windowStart: "2026-12-19T00:00:00.000Z",
  windowEnd: "2026-12-27T00:00:00.000Z",
  cursorToken: "",
};

function event(patch: Partial<CalendarRawEvent> & Pick<CalendarRawEvent, "id">): CalendarRawEvent {
  return {
    status: "confirmed",
    summary: "Visit",
    location: "12 River St, Richmond",
    start: "2026-12-26T09:00:00+11:00",
    business: "emoro",
    ...patch,
  };
}

test("calendar adapter detects added, rescheduled, and cancelled visits against google_calendar_event_id", async () => {
  const known = [
    { eventId: "evt-keep", business: "emoro" as const, jobId: "job-1", start: "2026-12-26T09:00:00+11:00", address: "12 River St" },
    { eventId: "evt-moved", business: "emoro" as const, jobId: "job-2", start: "2026-12-26T10:00:00+11:00", address: "8 Bridge Rd" },
    { eventId: "evt-gone", business: "emoro" as const, jobId: "job-3", start: "2026-12-26T11:00:00+11:00", address: "5 Smith St" },
  ];
  const live = [
    event({ id: "evt-keep" }),
    event({ id: "evt-moved", start: "2026-12-26T14:00:00+11:00", location: "8 Bridge Rd" }),
    event({ id: "evt-new", location: "44 Church St" }),
    event({ id: "evt-gone", status: "cancelled" }),
  ];
  const diff = diffCalendarEvents(live, known);
  assert.equal(diff.added.some((row) => row.eventId === "evt-new"), true);
  assert.equal(diff.rescheduled.some((row) => row.eventId === "evt-moved" && row.previousStart === "2026-12-26T10:00:00+11:00"), true);
  assert.equal(diff.cancelled.some((row) => row.eventId === "evt-gone"), true);

  const client: CalendarReadClient = {
    configured: true,
    async listWindow() {
      return live;
    },
  };
  const adapter = createCalendarAdapter({ business: "emoro", client, knownVisits: known });
  const result = await adapter.fetchWindow(window);
  assert.equal(result.ok, true);
  assert.equal(result.writesExternal, false);
  assert.equal(result.calendarEvents.some((row) => row.eventId === "evt-new"), true);
  assert.equal(result.evidence.some((row) => /added/.test(row.summary)), true);
  assert.equal(result.evidence.some((row) => /rescheduled/.test(row.summary)), true);
  assert.equal(result.evidence.some((row) => /cancelled/.test(row.summary)), true);
});

test("missing Calendar credentials fail gracefully as unconfigured and stale", async () => {
  const adapter = createCalendarAdapter({
    business: "emporo",
    client: { configured: false, async listWindow() { return []; } },
  });
  const result = await adapter.fetchWindow(window);
  assert.equal(result.ok, false);
  assert.equal(result.status, "unconfigured");
  assert.equal(result.dataStale, true);
});

test("a Calendar read error stays stale and does not throw", async () => {
  const adapter = createCalendarAdapter({
    business: "emoro",
    client: {
      configured: true,
      async listWindow() {
        throw new Error("calendar timeout");
      },
    },
  });
  const result = await adapter.fetchWindow(window);
  assert.equal(result.ok, false);
  assert.equal(result.status, "error");
  assert.equal(result.dataStale, true);
  assert.match(result.error, /calendar timeout/);
});
