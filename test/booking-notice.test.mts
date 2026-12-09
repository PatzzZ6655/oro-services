import assert from "node:assert/strict";
import test from "node:test";
import { planVisitMail, scheduleUpdatedBody } from "@/lib/platform/jobs/visits";
import { schedulePreview } from "@/lib/platform/schedule/preview";
import { bookingChangeLine, bookingDayNotice, bookingSoonNotice, melbourneWallTime, scheduleUpdatedNotice } from "@/lib/platform/schedule/notice";

const morning = new Date(melbourneWallTime(2026, 12, 6, 8, 0));
const laterMorning = new Date(melbourneWallTime(2026, 12, 6, 9, 0));

test("a visit more than 36 hours away keeps the existing sentence, and exactly 36 hours does too", () => {
  assert.equal(bookingChangeLine([{ date: "2026-12-08", time: "08:00" }], morning), bookingDayNotice);
  assert.equal(bookingChangeLine([{ date: "2026-12-07", time: "20:00" }], morning), bookingDayNotice);
  assert.equal(bookingChangeLine([{ date: "2026-12-08", time: "" }], new Date(melbourneWallTime(2026, 12, 6, 20, 0))), bookingDayNotice);
  assert.equal(bookingChangeLine([{ date: "2026-12-10", time: "" }, { date: "2026-12-12", time: "09:00" }], laterMorning), bookingDayNotice);
});

test("a visit under 36 hours away, including a date-only 8:00am, uses the short sentence", () => {
  assert.equal(bookingChangeLine([{ date: "2026-12-07", time: "08:00" }], morning), bookingSoonNotice);
  assert.equal(bookingChangeLine([{ date: "2026-12-07", time: "19:00" }], morning), bookingSoonNotice);
  assert.equal(bookingChangeLine([{ date: "2026-12-07", time: "" }], morning), bookingSoonNotice);
  assert.equal(bookingChangeLine([{ date: "2026-12-08", time: "" }], new Date(melbourneWallTime(2026, 12, 6, 20, 1))), bookingSoonNotice);
  assert.equal(bookingChangeLine([{ date: "2026-12-07", time: "" }], laterMorning), bookingSoonNotice);
  assert.equal(bookingChangeLine([
    { date: "2026-12-06", time: "18:00" },
    { date: "2026-12-20", time: "08:00" },
  ], morning), bookingSoonNotice);
  assert.equal(bookingSoonNotice, "If anything changes, just give us a call or reply to this email and we'll sort it out.");
});

test("both companies render the same notice in the first email and in Schedule Updated", () => {
  const far = new Date(melbourneWallTime(2026, 11, 1, 8, 0));
  const soon = new Date(melbourneWallTime(2026, 12, 6, 20, 0));
  for (const business of ["emoro", "emporo"] as const) {
    const created = schedulePreview({
      id: "job",
      business,
      address: "1 Test Street",
      names: ["Jean"],
      start: "2026-12-08T08:00:00+11:00",
      end: "",
      calendarEventId: "",
      emailThreadId: "thread",
      now: far,
    });
    const rushed = schedulePreview({
      id: "job",
      business,
      address: "1 Test Street",
      names: ["Jean"],
      start: "2026-12-07T08:00:00+11:00",
      end: "",
      calendarEventId: "event",
      emailThreadId: "thread",
      now: soon,
    });
    assert.match(created.booking, /Schedule|scheduled/);
    assert.equal(created.booking.includes(bookingDayNotice), true);
    assert.equal(created.update.includes(scheduleUpdatedNotice), true);
    assert.equal(created.update.includes(bookingDayNotice), false);
    assert.equal(rushed.booking.includes(bookingSoonNotice), true);
    assert.equal(rushed.update.includes(bookingSoonNotice), true);
    assert.equal(created.booking.includes("Please make sure we can reach the work area."), true);
    assert.equal(rushed.update.includes("Sorry for any inconvenience."), true);
    const updated = scheduleUpdatedBody({
      greeting: "Jean",
      address: "1 Test Street",
      business,
      visits: [
        { id: "a", date: "2026-12-07", time: "", place: "", eventId: "" },
        { id: "b", date: "2026-12-09", time: "11:00", place: "", eventId: "" },
      ],
      now: laterMorning,
    });
    assert.match(updated, new RegExp(business === "emporo" ? "Emporo Plumbing" : "Emoro Building"));
    assert.equal(updated.includes(bookingSoonNotice), true);
    assert.equal(updated.includes(bookingDayNotice), false);
    const first = planVisitMail({
      before: [],
      next: [{ id: "a", date: "2026-12-07", time: "", place: "", eventId: "" }],
      business,
      address: "1 Test Street",
      greeting: "Jean",
      tenantEmail: "jean@example.com",
      pmEmail: "pm@agency.com",
      ccPm: true,
      notify: false,
      now: laterMorning,
    });
    assert.equal(first?.body.includes(bookingSoonNotice), true);
    assert.equal(first?.body.includes("As discussed, we've booked"), true);
  }
});
