import assert from "node:assert/strict";
import test from "node:test";

import { calendarNotionProperties } from "@/lib/platform/calendar/notion";
import { notionDateHasOffset, notionDateProperty, notionPayloadHasIllegalDate, sanitizeNotionDateProperties } from "@/lib/platform/notion-date";
import { introNotionProperties } from "@/lib/platform/intro/plan";
import { planStepSkip } from "@/lib/jobs-app/step-skip";

test("Scheduled Date with a Melbourne offset omits time_zone", () => {
  const properties = calendarNotionProperties({
    eventId: "evt-1",
    start: "2026-12-21T17:00:00+11:00",
    end: "2026-12-21T18:00:00.000+11:00",
  });
  assert.deepEqual(properties["Scheduled Date"], {
    date: { start: "2026-12-21T17:00:00+11:00", end: "2026-12-21T18:00:00.000+11:00" },
  });
  assert.equal(JSON.stringify(properties).includes("time_zone"), false);
});

test("a naive local datetime may keep Australia/Melbourne", () => {
  assert.equal(notionDateHasOffset("2026-12-21T17:00:00"), false);
  assert.deepEqual(notionDateProperty({ start: "2026-12-21T17:00:00", timeZone: "Australia/Melbourne" }), {
    date: { start: "2026-12-21T17:00:00", time_zone: "Australia/Melbourne" },
  });
  const intro = introNotionProperties({ status: "sent", payload: "hello", stamp: "2026-12-21T17:00:00" });
  assert.deepEqual(intro["Intro Email at"], { date: { start: "2026-12-21T17:00:00", time_zone: "Australia/Melbourne" } });
});

test("an ISO stamp with Z drops time_zone", () => {
  const skip = planStepSkip({ step: "intro", status: "New Work Order", quoteFirst: false, now: "2026-12-21T06:00:00.000Z" });
  assert.deepEqual(skip.notion?.["Intro Email at"], { date: { start: "2026-12-21T06:00:00.000Z" } });
});

test("sanitize removes time_zone from offset date payloads", () => {
  const illegal = {
    "Scheduled Date": {
      date: { start: "2026-12-21T17:00:00+11:00", end: "2026-12-21T18:00:00.000+11:00", time_zone: "Australia/Melbourne" },
    },
  };
  assert.equal(notionPayloadHasIllegalDate({ properties: illegal }), true);
  const cleaned = sanitizeNotionDateProperties(illegal);
  assert.deepEqual(cleaned["Scheduled Date"], {
    date: { start: "2026-12-21T17:00:00+11:00", end: "2026-12-21T18:00:00.000+11:00" },
  });
  assert.equal(notionPayloadHasIllegalDate({ properties: cleaned }), false);
});
