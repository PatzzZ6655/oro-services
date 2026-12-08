import assert from "node:assert/strict";
import test from "node:test";

import { emailSendWindow } from "@/lib/platform/email-window";
import { completionInWindow } from "@/lib/platform/completion/plan";
import { introInWindow } from "@/lib/platform/intro/plan";
import { lowScoreReminderDue, pmReviewInWindow } from "@/lib/platform/pm-review/plan";

/** December is Melbourne daylight time (UTC+11). July is standard time (UTC+10). */
const summer = {
  before: new Date("2026-12-06T20:29:00.000Z"),
  open: new Date("2026-12-06T20:30:00.000Z"),
  late: new Date("2026-12-07T06:29:00.000Z"),
  close: new Date("2026-12-07T06:30:00.000Z"),
};
const winter = {
  before: new Date("2026-06-30T21:29:00.000Z"),
  open: new Date("2026-06-30T21:30:00.000Z"),
  late: new Date("2026-07-01T07:29:00.000Z"),
  close: new Date("2026-07-01T07:30:00.000Z"),
};

test("07:29 queues, 07:30 sends, 17:29 sends, and 17:30 queues", () => {
  for (const day of [summer, winter]) {
    for (const open of [emailSendWindow, introInWindow, completionInWindow, pmReviewInWindow]) {
      assert.equal(open(day.before), false);
      assert.equal(open(day.open), true);
      assert.equal(open(day.late), true);
      assert.equal(open(day.close), false);
    }
  }
});

test("a low-score reminder is due once it was queued before today's 07:30", () => {
  assert.equal(lowScoreReminderDue(summer.before, summer.open), true);
  assert.equal(lowScoreReminderDue(summer.open, summer.open), false);
  assert.equal(lowScoreReminderDue(summer.open, summer.late), false);
});
