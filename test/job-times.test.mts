import assert from "node:assert/strict";
import test from "node:test";
import { reminderMove, syncJobTime, type JobClock } from "@/lib/job-status/times";

const empty: JobClock = {
  work: "",
  collectDate: "",
  collectTime: "",
  returnDate: "",
  returnTime: "",
  waitingDate: "",
  waitingTime: "",
  workEventId: "",
  collectEventId: "",
  returnEventId: "",
  waitingEventId: "",
};

test("a job-page or Telegram time change updates one field, the shadow calendar, and a draft", () => {
  assert.equal(reminderMove("2026-12-04", ""), "cancel");
  assert.equal(reminderMove("2026-12-04", "2026-12-05"), "move");
  assert.equal(reminderMove("2026-12-04T09:00", "2026-12-04T09:00"), "keep");
  const moved = syncJobTime({
    kind: "collect",
    before: { ...empty, collectDate: "2026-12-04", collectEventId: "event-1" },
    next: { ...empty, collectDate: "2026-12-05", collectTime: "09:00", collectEventId: "event-1" },
    jobId: "job-1",
    business: "emoro",
    address: "TEST 1 Test Street",
    subject: "Repair Request At TEST 1 Test Street – Emoro Building",
    threadId: "thread-1",
    pmEmail: "pm@example.com",
    tenantEmail: "tenant@example.com",
  });
  assert.equal(moved.effect, "move");
  assert.equal(moved.sends, false);
  assert.equal(moved.writesNotion, false);
  assert.equal(moved.calendar?.created, false);
  assert.equal(moved.calendar?.summary, "TEST 1 Test Street_Schedule Updated");
  assert.equal(moved.draft?.sends, false);
  assert.equal(moved.draft?.inReplyTo, "thread-1");
  assert.equal(moved.draft?.to, "pm@example.com");
  assert.match(moved.draft?.body ?? "", /Sorry, we need to change the key collection/);
  const cleared = syncJobTime({
    kind: "return",
    before: { ...empty, returnDate: "2026-12-04" },
    next: empty,
    jobId: "job-1",
    business: "emoro",
    address: "TEST 1 Test Street",
    subject: "Repair Request",
    threadId: "thread-1",
    pmEmail: "pm@example.com",
    tenantEmail: "",
  });
  assert.equal(cleared.effect, "cancel");
  assert.equal(cleared.calendar, null);
  assert.equal(cleared.draft, null);
  const work = syncJobTime({
    kind: "work",
    before: { ...empty, work: "2026-12-04T09:00" },
    next: { ...empty, work: "2026-12-06" },
    jobId: "job-1",
    business: "emoro",
    address: "TEST 1 Test Street",
    subject: "Repair Request At TEST 1 Test Street",
    threadId: "thread-1",
    pmEmail: "pm@example.com",
    tenantEmail: "tenant@example.com",
  });
  assert.equal(work.draft?.to, "tenant@example.com");
  assert.equal(work.draft?.cc, "pm@example.com");
  assert.equal(work.calendar?.allDay, true);
  const waiting = syncJobTime({
    kind: "waiting",
    before: empty,
    next: { ...empty, waitingDate: "2026-12-20" },
    jobId: "job-1",
    business: "emoro",
    address: "TEST 1 Test Street",
    subject: "Repair Request",
    threadId: "thread-1",
    pmEmail: "pm@example.com",
    tenantEmail: "tenant@example.com",
  });
  assert.equal(waiting.draft, null);
  assert.equal(waiting.calendar?.allDay, true);
  assert.equal(waiting.sends, false);
});
