import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { melbourneDayNumber } from "@/lib/jobs-app/calendar-badge";
import { holidayMarks, ownReminderResource, ownReminderUrl, plusHour } from "@/lib/platform/calendar/own-event";
import { slotChoices, slotConfirmLine, slotSituation, slotStatusLine, slotWhen } from "@/lib/job-status/slot-ask";

test("a slot with no visit, a silent saved time, and a notified future visit offer different choices", () => {
  assert.equal(slotSituation([], false), "none");
  assert.deepEqual(slotChoices("none"), ["remind", "book"]);
  assert.equal(slotStatusLine("none", ""), "这单还没约过时间");
  assert.equal(slotSituation([{ date: "2026-12-15", time: "10:00" }], false), "silent");
  assert.equal(slotStatusLine("silent", slotWhen("2026-12-15", "10:00")), "这单已约 周二 15 Dec 10:00，之前的时间没发过通知");
  assert.equal(slotSituation([{ date: "2026-12-15", time: "10:00" }], true), "booked");
  assert.deepEqual(slotChoices("booked"), ["remind", "change", "add"]);
  assert.match(slotStatusLine("booked", "周二 15 Dec 10:00"), /已通知租客/);
  const first = slotConfirmLine({ choice: "book", situation: "none", address: "1 Test St", greeting: "Jean", tenantEmail: "jean@example.com", pmEmail: "pm@example.com", business: "emoro", date: "2026-12-15", time: "10:00" });
  assert.match(first, /jean@example.com/);
  assert.match(first, /pm@example.com/);
  const updated = slotConfirmLine({ choice: "change", situation: "booked", address: "1 Test St", greeting: "Jean", tenantEmail: "jean@example.com", pmEmail: "pm@example.com", business: "emoro", date: "2026-12-16", time: "11:00" });
  assert.match(updated, /将只发给 jean@example.com/);
  assert.equal(updated.includes("pm@example.com"), false);
  assert.match(slotConfirmLine({ choice: "remind", situation: "none", address: "", greeting: "", tenantEmail: "", pmEmail: "", business: "emoro", date: "2026-12-15", time: "10:00" }), /不会通知任何人/);
});

test("a reminder has no guests, does not notify, and a holiday is only a day label", () => {
  assert.equal(plusHour("09:00"), "10:00");
  const body = ownReminderResource({ title: "Call back", date: "2026-12-14", start: "09:00", end: "10:00", note: "Keys", calendar: "reminders", jobId: "job-1", business: "emoro", address: "Unit 3/936 Station St" });
  assert.ok(body);
  assert.equal("attendees" in body, false);
  assert.deepEqual(body.reminders, { useDefault: false });
  assert.match(String(body.description), /https:\/\/www\.orosvc\.com\/jobs\/job\/job-1\?business=emoro/);
  assert.match(ownReminderUrl("cal-id", "event-1"), /sendUpdates=none$/);
  const marks = holidayMarks([
    { summary: "Christmas Day", status: "confirmed", startDate: "2026-12-25", endDate: "2026-12-26" },
    { summary: "Tentative Day", status: "tentative", startDate: "2026-12-26", endDate: "2026-12-27" },
    { summary: "Cancelled Day", status: "cancelled", startDate: "2026-12-27", endDate: "2026-12-28" },
  ]);
  assert.deepEqual(marks, [{ day: "2026-12-25", name: "Christmas Day" }, { day: "2026-12-26", name: "Tentative Day" }]);
  assert.equal(melbourneDayNumber(new Date("2026-12-13T14:00:00Z")), 14);
  const route = readFileSync(new URL("../src/app/jobs/api/calendar/route.ts", import.meta.url), "utf8");
  const screen = readFileSync(new URL("../src/components/jobs/calendar-screen.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../src/app/jobs/calendar/page.tsx", import.meta.url), "utf8");
  const manifest = readFileSync(new URL("../public/jobs/calendar/manifest.webmanifest", import.meta.url), "utf8");
  const jobsManifest = readFileSync(new URL("../public/jobs/manifest.webmanifest", import.meta.url), "utf8");
  assert.equal(route.includes("applyBooking"), false);
  assert.match(route, /mode !== "reminder"/);
  assert.equal(screen.includes("Saving the visit"), false);
  assert.match(screen, /openSlot/);
  assert.match(screen, /applyCalendarBadge/);
  assert.match(screen, /aria-label="Refresh"/);
  assert.match(screen, /overscrollBehaviorY = "none"/);
  assert.match(screen, /overscroll-y-contain/);
  assert.equal(readFileSync(new URL("../src/app/jobs/layout.tsx", import.meta.url), "utf8").includes("overscroll"), false);
  assert.match(page, /\/jobs\/calendar\/manifest\.webmanifest/);
  assert.match(manifest, /"start_url": "\/jobs\/calendar"/);
  assert.match(manifest, /"name": "ORO Calendar"/);
  assert.match(manifest, /"short_name": "Calendar"/);
  assert.match(manifest, /"display": "standalone"/);
  assert.match(jobsManifest, /"start_url": "\/jobs"/);
  assert.match(jobsManifest, /"name": "ORO Jobs"/);
});
