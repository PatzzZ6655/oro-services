import assert from "node:assert/strict";
import test from "node:test";
import { bookedTenantSms } from "@/lib/jobs-app/sms";
import { bookedSchedulePreviews, scheduleGreeting, schedulePreview, scheduleWhen } from "@/lib/platform/schedule/preview";

test("a booked visit previews the tenant emails and the calendar event", () => {
  assert.equal(scheduleWhen("2026-12-02T02:00:00.000Z", "2026-12-02T03:00:00.000Z"), "Wednesday 2 December, 1:00 PM to 2:00 PM");
  assert.equal(scheduleWhen("2026-12-14T10:00", ""), "Monday 14 December, 10:00 AM");
  assert.equal(scheduleWhen("2026-12-14T14:00", ""), "Monday 14 December, 2:00 PM");
  assert.equal(scheduleGreeting(["TEST Jean"]), "Jean");
  assert.equal(scheduleGreeting(["Daniel Brunt", "Maritza Brunt"]), "Daniel and Maritza");
  const row = schedulePreview({
    id: "job",
    business: "emoro",
    address: "6 Maple Gr, MITCHAM",
    names: ["Daniel"],
    start: "2026-12-02T02:00:00.000Z",
    end: "2026-12-02T03:00:00.000Z",
    calendarEventId: "",
    emailThreadId: "thread-1",
  });
  assert.match(row.booking, /We have scheduled our visit to 6 Maple Gr, MITCHAM for Wednesday 2 December, 1:00 PM to 2:00 PM/);
  assert.match(row.booking, /Please make sure we can reach the work area/);
  assert.match(row.booking, /at least 24 hours beforehand/);
  assert.equal(row.booking.includes("Sorry for any inconvenience"), false);
  assert.match(row.update, /Just a quick update/);
  assert.match(row.update, /Sorry for any inconvenience/);
  assert.match(row.update, /If the new time doesn't suit you, just reply to this email and we'll happily find another time that works\./);
  assert.equal(row.update.includes("at least 24 hours beforehand"), false);
  assert.equal(row.calendarTitle, "6 Maple Gr, MITCHAM_Schedule Created");
  assert.match(row.thread, /one email thread/);
  const updated = schedulePreview({ ...{
    id: "job",
    business: "emporo" as const,
    address: "7A Cohuna St, Broadmeadows",
    names: ["Sam"],
    start: "2026-12-02",
    end: "",
    calendarEventId: "event-1",
    emailThreadId: "",
  } });
  assert.equal(updated.calendarTitle, "7A Cohuna St, Broadmeadows_Schedule Updated");
  assert.match(updated.update, /Emporo Plumbing/);
  assert.match(updated.thread, /no email thread/);
  const sms = bookedTenantSms({ names: ["Daniel"], recipientCount: 1, brand: "Emoro Building", address: "6 Maple Gr", scheduled: "2026-12-02T02:00:00.000Z" });
  assert.match(sms, /as early as you can/);
  assert.equal(sms.includes("24 hours"), false);
  assert.equal(bookedSchedulePreviews({ status: "error" }, "2026-12-01")[0]?.example, true);
});
