import assert from "node:assert/strict";
import test from "node:test";

import { shadowVisitPlan } from "@/lib/job-status/keys";
import { googleEventResource } from "@/lib/platform/calendar/write";
import { departAlerts, runDepartReminders } from "@/lib/jobs-app/depart-reminder";
import {
  departReminderDue,
  departReminderEnabled,
  departReminderMinutes,
  departReminderText,
  readWeather,
  travelGaps,
  travelMinutes,
  unscheduledJob,
  visitIcon,
  visitIconMark,
} from "@/lib/jobs-app/calendar-phase2";
import type { Query } from "@/lib/jobs/queries";

test("travel uses the suburb already on the address and does not call a routing service", () => {
  assert.equal(travelMinutes("12 Test St, Testville VIC 3000", "14 Test St, Testville"), 15);
  assert.equal(travelMinutes("12 Test St, Richmond VIC 3121", "4 Beach Rd, Brighton VIC 3186"), 35);
  assert.equal(travelMinutes("12 Test St", "4 Beach Rd"), 25);
  const gaps = travelGaps([
    { id: "a", address: "12 Test St, Richmond VIC 3121", startMs: 1, allDay: false },
    { id: "b", address: "4 Beach Rd, Brighton VIC 3186", startMs: 2, allDay: false },
    { id: "c", address: "All day", startMs: 0, allDay: true },
  ]);
  assert.deepEqual(gaps, [{ afterId: "a", beforeId: "b", minutes: 35 }]);
});

test("visit icons cover repair, inspect, return, and outdoor work", () => {
  assert.equal(visitIcon("In Progress", "washer"), "repair");
  assert.equal(visitIcon("Quoting", "look at the leak"), "inspect");
  assert.equal(visitIcon("In Progress", "return visit"), "return");
  assert.equal(visitIcon("Mark as Job Finish", "done"), "return");
  assert.equal(visitIcon("In Progress", "roof gutter"), "outdoor");
  assert.equal(visitIconMark("repair"), "🔧");
  assert.equal(unscheduledJob("Contacting Tenant 1", "", 0), true);
  assert.equal(unscheduledJob("Contacting Tenant 1", "2026-12-09T09:00", 0), false);
  assert.equal(unscheduledJob("Complete", "", 0), false);
  assert.equal(unscheduledJob("In Progress", "", 1), false);
});

test("weather is read from the free daily forecast", () => {
  const days = readWeather({ daily: { time: ["2026-12-09"], weather_code: [61], temperature_2m_max: [22.4], temperature_2m_min: [14.2] } });
  assert.deepEqual(days, [{ day: "2026-12-09", label: "Rain", high: 22, low: 14 }]);
  assert.equal(readWeather({}).length, 0);
});

test("a new calendar event keeps the address and a depart popup only when the view flag is on", () => {
  const previous = process.env.PLATFORM_NATIVE_CALENDAR_VIEW;
  delete process.env.PLATFORM_NATIVE_CALENDAR_VIEW;
  const off = shadowVisitPlan({ id: "job-1", business: "emoro", address: "99 Native Test St, Testville", date: "2026-12-09", time: "09:00" });
  assert.equal(off.payload.location, "99 Native Test St, Testville");
  assert.equal(off.payload.departMinutes, undefined);
  assert.equal(departReminderMinutes("", false), "");
  process.env.PLATFORM_NATIVE_CALENDAR_VIEW = "1";
  const created = shadowVisitPlan({ id: "job-1", business: "emoro", address: "99 Native Test St, Testville", date: "2026-12-09", time: "09:00" });
  assert.equal(created.payload.location, "99 Native Test St, Testville");
  assert.equal(created.payload.departMinutes, "15");
  const existing = shadowVisitPlan({ id: "job-1", business: "emoro", address: "99 Native Test St, Testville", date: "2026-12-09", time: "09:00", eventId: "evt-1" });
  assert.equal(existing.payload.departMinutes, undefined);
  const body = googleEventResource(created.payload);
  assert.equal(body.location, "99 Native Test St, Testville");
  const reminders = body.reminders as { overrides: { minutes: number }[] };
  assert.deepEqual(reminders.overrides.map((item) => item.minutes).sort((left, right) => left - right), [15, 60]);
  if (previous === undefined) delete process.env.PLATFORM_NATIVE_CALENDAR_VIEW;
  else process.env.PLATFORM_NATIVE_CALENDAR_VIEW = previous;
});

test("the depart reminder stays off, is silent in shape, and a dry run does not post", async () => {
  assert.equal(departReminderEnabled({}), false);
  const now = Date.parse("2026-12-09T09:00:00+11:00");
  const start = Date.parse("2026-12-09T09:15:00+11:00");
  assert.equal(departReminderDue(start, now), true);
  assert.equal(departReminderDue(start + 30 * 60 * 1000, now), false);
  const text = departReminderText("99 Native Test St, Testville", "09:15");
  assert.equal(text.split("\n").length, 2);
  assert.match(text, /🚗 <b>Depart<\/b>/);
  const alerts = departAlerts([{
    id: "visit-1",
    jobId: "42f91037-f9ca-8100-a6aa-d3485b787543",
    business: "emoro",
    address: "99 Native Test St, Testville",
    date: "2026-12-09",
    time: "09:15",
    phones: ["0430016655"],
    alertedStart: "",
  }], now);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]?.text.split("\n").length, 2);
  const sent: string[] = [];
  const result = await runDepartReminders({
    query: (async () => [{
      id: "visit-1",
      job_id: "42f91037-f9ca-8100-a6aa-d3485b787543",
      business: "emoro",
      address: "99 Native Test St, Testville",
      visit_date: "2026-12-09",
      visit_time: "09:15",
      phones: "0430016655",
      alerted_start: "",
    }]) as Query,
    now: new Date(now),
    dryRun: true,
    env: { PLATFORM_NATIVE_DEPART_REMINDER: "1" },
    send: async () => {
      sent.push("posted");
      return true;
    },
  });
  assert.equal(result.sent, 0);
  assert.deepEqual(sent, []);
  assert.equal(result.alerts.length, 1);
});
