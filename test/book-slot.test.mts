import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookDayChips, bookTimeChips, bookingConfirmAllowed, bookingSummary, suggestBookSlot } from "@/lib/job-status/book-slot";
import { bookingActions, bookingMail, cancelVisitEmail, needsBooking, orderScheduleJobs } from "@/lib/job-status/booking-plan";

const saturday = new Date("2026-12-05T01:00:00Z");
const sunday = new Date("2026-12-06T01:00:00Z");

test("a proposed or scheduled time is kept, otherwise tomorrow 8:00am skips Sunday", () => {
  assert.deepEqual(suggestBookSlot({ scheduled: "2026-12-08T14:00:00+11:00" }, sunday), { date: "2026-12-08", time: "14:00" });
  assert.deepEqual(suggestBookSlot({ dayKey: "tue", timeLabel: "8am" }, sunday), { date: "2026-12-08", time: "08:00" });
  assert.deepEqual(suggestBookSlot({}, saturday), { date: "2026-12-07", time: "08:00" });
  assert.deepEqual(suggestBookSlot({}, sunday), { date: "2026-12-07", time: "08:00" });
});

test("day and time chips are labelled for one tap", () => {
  const days = bookDayChips(sunday);
  assert.deepEqual(days.slice(0, 2).map((chip) => chip.label), ["Today", "Tomorrow"]);
  assert.equal(days.filter((chip) => chip.label !== "Today" && chip.label !== "Tomorrow").length, 5);
  assert.match(days.map((chip) => chip.label).join(" "), /Tue 8 Dec/);
  assert.deepEqual(bookTimeChips.map((chip) => chip.label), ["7:30", "8:00", "9:00", "10:00", "11:00", "12:00", "1:00pm", "2:00pm", "3:00pm", "Morning", "Afternoon"]);
  assert.equal(bookingSummary({ date: "2026-12-08", time: "08:00" }), "Booking: Tue 8 Dec, 8:00am");
  assert.equal(bookingSummary({ date: "2026-12-08", time: "" }), "Booking: Tue 8 Dec");
});

test("only the test job can be confirmed while the guard is on", () => {
  assert.equal(bookingConfirmAllowed("0430016655", { PLATFORM_TEST_ONLY_JOBS: "1" }).allowed, true);
  assert.equal(bookingConfirmAllowed("0412345678", { PLATFORM_TEST_ONLY_JOBS: "1" }).allowed, false);
  assert.equal(bookingConfirmAllowed("0412345678", { PLATFORM_TEST_ONLY_JOBS: "0" }).allowed, true);
});

test("PLATFORM_REAL_CALENDAR lets a real job book while the test guard stays on", () => {
  const guard = { PLATFORM_TEST_ONLY_JOBS: "1" };
  assert.equal(bookingConfirmAllowed("0430016655", guard).allowed, true);
  assert.equal(bookingConfirmAllowed("0412345678", guard).allowed, false);
  assert.equal(bookingConfirmAllowed("0412345678", { ...guard, PLATFORM_REAL_CALENDAR: "0" }).allowed, false);
  assert.equal(bookingConfirmAllowed("0412345678", { ...guard, PLATFORM_REAL_CALENDAR: "1" }).allowed, true);
  assert.equal(bookingConfirmAllowed("0430016655", { ...guard, PLATFORM_REAL_CALENDAR: "1" }).allowed, true);
  assert.equal(bookingConfirmAllowed("0412345678", { PLATFORM_TEST_ONLY_JOBS: "1", PLATFORM_REAL_CALENDAR: "yes" }).allowed, false);
});

test("schedule lists jobs that need a time before booked visits", () => {
  const jobs = orderScheduleJobs([
    { id: "b", business: "emoro", address: "2 Booked St", tenant: "Sam", title: "", status: "Scheduled", scheduled: "2026-12-10T09:00" },
    { id: "a", business: "emoro", address: "9 Later St", tenant: "Jo", title: "", status: "Scheduled", scheduled: "2026-12-08T08:00" },
    { id: "t", business: "emoro", address: "3 Reach St", tenant: "Ned", title: "", status: "Time Confirming", scheduled: "" },
    { id: "c", business: "emporo", address: "1 Need St", tenant: "Pat", title: "", status: "Contacting Tenant 1", scheduled: "" },
    { id: "k", business: "emoro", address: "Key St", tenant: "Lee", title: "", status: "In Progress (Collect Key)", scheduled: "" },
    { id: "n", business: "emoro", address: "Unit 2/55 Thea Gr", tenant: "Awais", title: "", status: "New Work Order", scheduled: "" },
    { id: "z", business: "emoro", address: "Done St", tenant: "Ann", title: "", status: "Complete", scheduled: "" },
  ]);
  assert.deepEqual(jobs.map((job) => job.id), ["c", "t", "k", "n", "a", "b"]);
  assert.deepEqual(orderScheduleJobs(jobs, "thea").map((job) => job.id), ["n"]);
  assert.equal(needsBooking("Contacting Tenant (Waiting)"), true);
  assert.equal(needsBooking("Time Confirming"), true);
  assert.equal(needsBooking("Scheduled"), false);
  assert.deepEqual(orderScheduleJobs([{ id: "hot", business: "emoro", address: "Hot St", tenant: "Bea", title: "", status: "Scheduled", scheduled: "2026-12-20T09:00", emergency: true }, { id: "c", business: "emoro", address: "1 Need St", tenant: "Pat", title: "", status: "Contacting Tenant 0", scheduled: "" }]).map((job) => job.id), ["hot", "c"]);
  assert.deepEqual(orderScheduleJobs(jobs, "sam").map((job) => job.id), ["b"]);
  assert.deepEqual(bookingActions(false), ["book"]);
  assert.deepEqual(bookingActions(true), ["change", "add", "cancel"]);
});

test("cancel mail is tenant only, and a later booking does not CC the property manager", () => {
  const cancel = cancelVisitEmail({ name: "Sam", when: "Tue 8 Dec", brand: "Emoro Building" });
  assert.equal(cancel, "Hi Sam, just letting you know we've cancelled the visit on Tue 8 Dec. We'll be in touch to find another time that works for you. Thanks, Pat - Emoro Building");
  assert.equal(/24 hours|terms|policy/i.test(cancel), false);
  const first = bookingMail({
    action: "book",
    introduced: false,
    notify: true,
    slot: { date: "2026-12-08", time: "08:00" },
    address: "1 Need St",
    greeting: "Sam",
    tenantEmail: "sam@example.com",
    pmEmail: "pm@agency.com",
    business: "emoro",
    brand: "Emoro Building",
    before: [],
    next: [{ id: "visit-1", date: "2026-12-08", time: "08:00", place: "", eventId: "" }],
  });
  assert.equal(first?.cc, "pm@agency.com");
  assert.equal(first?.send, true);
  const again = bookingMail({
    action: "book",
    introduced: true,
    notify: true,
    slot: { date: "2026-12-09", time: "09:00" },
    address: "1 Need St",
    greeting: "Sam",
    tenantEmail: "sam@example.com",
    pmEmail: "pm@agency.com",
    business: "emoro",
    brand: "Emoro Building",
    before: [],
    next: [{ id: "visit-1", date: "2026-12-09", time: "09:00", place: "", eventId: "" }],
  });
  assert.equal(again?.cc, "");
  assert.match(again?.subject ?? "", /Schedule Updated/);
  const quiet = bookingMail({
    action: "cancel",
    introduced: true,
    notify: false,
    slot: { date: "2026-12-08", time: "08:00" },
    address: "1 Need St",
    greeting: "Sam",
    tenantEmail: "sam@example.com",
    pmEmail: "pm@agency.com",
    business: "emoro",
    brand: "Emoro Building",
    before: [],
    next: [],
  });
  assert.equal(quiet?.send, false);
  assert.equal(quiet?.cc, "");
});

test("the jobs home opens Schedule after New job", () => {
  const home = readFileSync(new URL("../src/components/jobs/home-screen.tsx", import.meta.url), "utf8");
  const actions = home.slice(home.indexOf('href="/jobs/new"'));
  const order = ["/jobs/new", "/jobs/schedule", "/internal/sms-reply", "/jobs/leave"].map((href) => actions.indexOf(href));
  assert.equal(order.every((index) => index >= 0), true);
  assert.deepEqual(order, [...order].sort((left, right) => left - right));
});
