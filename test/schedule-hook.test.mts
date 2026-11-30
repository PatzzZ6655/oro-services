import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { allowScheduleHook, planScheduleHook, resetScheduleHookLimits, scheduleFromNotionHook, scheduleRecordUrl, scheduleSecretOk } from "@/lib/platform/automations/schedule-hook";

const secret = "schedule-hook-secret-value";
const pageId = "37391037-f9ca-802d-9819-e3a8d212fdd5";

function payload() {
  return {
    source: { type: "automation", automation_id: "auto", action_id: "act", event_id: "evt", attempt: 1 },
    data: {
      object: "page",
      id: pageId,
      parent: { type: "database_id", database_id: "unused" },
      properties: {
        "Scheduled Date": { date: { start: "2026-12-01T09:00:00.000+11:00", end: null } },
        "Property Address (rollup)": { rollup: { array: [{ title: [{ plain_text: "1 Test Street" }] }] } },
        "Job Description": { rich_text: [{ plain_text: "Leaking tap" }] },
        "Priority Level": { select: { name: "High" } },
        "Google Calendar Event ID": { rich_text: [{ plain_text: "event-1" }] },
        "Scheduled Email Send": { checkbox: true },
        "Tenant Name (rollup)": { rollup: { array: [{ title: [{ plain_text: "Test Tenant" }] }] } },
        "Contact Phone": { rollup: { array: [{ phone_number: "0430016655" }] } },
      },
    },
  };
}

test("the schedule hook checks the secret and reads the page Notion included", () => {
  assert.equal(scheduleSecretOk("short", secret), false);
  assert.equal(scheduleSecretOk(secret, secret), true);
  const parsed = scheduleFromNotionHook(payload(), "emoro");
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.row.id, pageId.replace(/-/g, ""));
    assert.equal(parsed.row.address, "1 Test Street");
    assert.equal(parsed.row.calendarEventId, "event-1");
    assert.equal(parsed.row.scheduleEmailSent, true);
    assert.equal(parsed.row.contactPhone, "0430016655");
  }
  assert.equal(scheduleFromNotionHook(payload(), null).ok, false);
  resetScheduleHookLimits();
  for (let index = 0; index < 30; index += 1) assert.equal(allowScheduleHook("tester", 1_000), true);
  assert.equal(allowScheduleHook("tester", 1_000), false);
});

test("the schedule hook plans one job and does not call Notion, Google, or Make", () => {
  const parsed = scheduleFromNotionHook(payload(), "emoro");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const actions = planScheduleHook(parsed.row);
  assert.equal(actions[0]?.type, "calendar");
  assert.equal(actions[0]?.payload.reminderMinutes, "60");
  assert.equal(actions.some((action) => action.executed), false);
  assert.equal(scheduleRecordUrl(""), false);
  assert.equal(scheduleRecordUrl("postgres://user:secret@ep-example.neon.tech/neondb?options=br-dry-field-a79cq56f"), false);
  assert.equal(scheduleRecordUrl("postgres://user:secret@ep-example.neon.tech/neondb"), true);
  const route = readFileSync(new URL("../src/app/api/platform/notion-schedule-hook/route.ts", import.meta.url), "utf8");
  assert.match(route, /x-oro-schedule-secret/);
  assert.match(route, /allowScheduleHook/);
  assert.equal(route.includes("api.notion.com"), false);
  assert.equal(route.includes("googleapis"), false);
  assert.equal(route.includes("make.com"), false);
});
