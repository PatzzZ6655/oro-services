import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { chaseKeyboard, signedCallback } from "@/lib/job-status/chase";
import { landlordChaseEmail, landlordChaseSms, tenantChaseSms } from "@/lib/job-status/copy";
import {
  collectKeyDraft,
  collectedStatus,
  collectPendingStatus,
  emporoWaitingStatus,
  emoroWaitingStatus,
  keyCheckKeyboard,
  keyPendingStatus,
  keyYesStatus,
  resumeWorkStatus,
  shadowVisitPlan,
  waitingFollowUpDue,
  waitingFollowUpMs,
  waitingStatus,
} from "@/lib/job-status/keys";
import { applyWaitCallback } from "@/lib/job-status/telegram-dispatch";

const secret = "chase-secret-value";
const day = 24 * 60 * 60 * 1000;

test("a collected key is In Progress, and waiting is the Emoro option", () => {
  assert.equal(collectPendingStatus, "In Progress (Collect Key)");
  assert.equal(keyPendingStatus("collect"), "In Progress (Collect Key)");
  assert.equal(keyYesStatus("collect"), "In Progress");
  assert.equal(collectedStatus, "In Progress");
  assert.equal(keyPendingStatus("return"), "In Progress (Return Key)");
  assert.equal(keyYesStatus("return"), "Mark as Job Finish");
  assert.equal(waitingStatus("emoro"), emoroWaitingStatus);
  assert.equal(waitingStatus("emporo"), emporoWaitingStatus);
  assert.equal(emporoWaitingStatus, "In Progress");
  assert.equal(resumeWorkStatus, "In Progress");
  assert.equal(waitingFollowUpMs, 14 * day);
});

test("no date waits 14 days, and a chosen date waits until 18:00 or the clock time", () => {
  const now = new Date("2026-12-01T07:00:00.000Z");
  assert.equal(waitingFollowUpDue({ pausedAt: new Date(now.getTime() - 14 * day).toISOString() }, now), true);
  assert.equal(waitingFollowUpDue({ pausedAt: new Date(now.getTime() - 13 * day).toISOString() }, now), false);
  assert.equal(waitingFollowUpDue({ pausedAt: new Date(now.getTime() - 20 * day).toISOString(), followDate: "2026-12-20" }, now), false);
  assert.equal(waitingFollowUpDue({ pausedAt: "2026-12-01T00:00:00.000Z", followDate: "2026-12-04" }, new Date("2026-12-04T06:00:00.000Z")), false);
  assert.equal(waitingFollowUpDue({ pausedAt: "2026-12-01T00:00:00.000Z", followDate: "2026-12-04" }, new Date("2026-12-04T07:00:00.000Z")), true);
  assert.equal(waitingFollowUpDue({ pausedAt: "2026-12-01T00:00:00.000Z", followDate: "2026-12-04", followTime: "09:00" }, new Date("2026-12-03T21:00:00.000Z")), false);
  assert.equal(waitingFollowUpDue({ pausedAt: "2026-12-01T00:00:00.000Z", followDate: "2026-12-04", followTime: "09:00" }, new Date("2026-12-03T22:00:00.000Z")), true);
  const reminded = "2026-12-04T07:00:00.000Z";
  assert.equal(waitingFollowUpDue({ pausedAt: "2026-12-01T00:00:00.000Z", followDate: "2026-12-04", lastRemindedAt: reminded }, new Date("2026-12-05T07:00:00.000Z")), false);
  assert.equal(waitingFollowUpDue({ pausedAt: "2026-12-01T00:00:00.000Z", followDate: "2026-12-04", lastRemindedAt: reminded }, new Date("2026-12-18T07:00:00.000Z")), true);
  assert.equal(waitingFollowUpDue({ pausedAt: new Date(now.getTime() - 14 * day).toISOString() }, new Date("2026-12-01T10:00:00.000Z")), false);
});

test("a date-only key visit is an all-day calendar plan and does not mention a time", () => {
  const plan = shadowVisitPlan({ id: "job-1", business: "emoro", address: "TEST 1 Test Street", date: "2026-12-04", time: "" });
  assert.equal(plan.created, false);
  assert.equal(plan.executed, false);
  assert.equal(plan.allDay, true);
  assert.equal(plan.payload.allDay, "true");
  assert.equal(plan.payload.start, "2026-12-04");
  assert.equal(plan.payload.end, "2026-12-05");
  assert.equal(plan.summary, "TEST 1 Test Street_Schedule Created");
  const updated = shadowVisitPlan({ id: "job-1", business: "emoro", address: "TEST 1 Test Street", date: "2026-12-04", time: "09:00", eventId: "event-1" });
  assert.equal(updated.allDay, false);
  assert.equal(updated.summary, "TEST 1 Test Street_Schedule Updated");
  const email = collectKeyDraft({ address: "TEST 1 Test Street", date: "2026-12-04", time: "", brand: "Emoro Building", subject: "Repair Request At TEST 1 Test Street – Emoro Building", threadId: "thread-1", pmEmail: "pm@example.test", reschedule: false });
  assert.match(email.body, /on Friday 4 December/);
  assert.equal(/time slot/i.test(email.body), false);
  assert.equal(/\b(am|pm)\b/.test(email.body), false);
  assert.equal(email.sends, false);
  assert.equal(email.inReplyTo, "thread-1");
  const timed = collectKeyDraft({ address: "TEST 1 Test Street", date: "2026-12-04", time: "09:00", brand: "Emoro Building", subject: "Repair Request", threadId: "thread-1", pmEmail: "pm@example.test", reschedule: false });
  assert.match(timed.body, /at 9:00 am/);
});

test("landlord wording is separate from the tenant chase", () => {
  const fields = { name: "Fixture Tenant", brand: "Emoro Building", address: "TEST 1 Test Street", agency: "Example Agency" };
  const landlord = landlordChaseSms(1, fields);
  const tenant = tenantChaseSms(1, fields);
  assert.notEqual(landlord, tenant);
  assert.match(landlord, /asked us to get in touch/);
  assert.equal(/called a few times|couldn't reach|could not reach/i.test(landlord), false);
  assert.equal(/called a few times|couldn't reach/i.test(landlordChaseSms(2, fields)), false);
  const letter = landlordChaseEmail({ ...fields, subject: "Repair Request At TEST 1 Test Street – Emoro Building", threadId: "thread-1", pmEmail: "pm@example.test", to: "owner@example.test" });
  assert.equal(letter.sends, false);
  assert.equal(letter.cc, "pm@example.test");
  assert.match(letter.body, /whenever is convenient/);
  assert.equal(/time slot|couldn't reach/i.test(letter.body), false);
});

test("every progress reminder can pause, and Waiting opens a date page", async () => {
  const id = "ab".repeat(8);
  const chaseKeys = chaseKeyboard(id, secret).inline_keyboard.flat().map((button) => button.text);
  const keyKeys = keyCheckKeyboard(id, secret, signedCallback, false).inline_keyboard.flat().map((button) => button.text);
  assert.deepEqual(chaseKeys, ["还没回", "已回复，时间待确定", "约好了"]);
  assert.equal(keyKeys.includes("PM 让等 / Waiting"), true);
  const paused: string[] = [];
  const sent: { method: string; body: Record<string, unknown> }[] = [];
  const result = await applyWaitCallback({
    update: { callback_query: { id: "q1", data: signedCallback("kw", id, secret), message: { message_id: 3, text: "钥匙拿到了吗？\nTEST 1 Test Street", chat: { id: 99 } } } },
    secret,
    expectedChatId: "99",
    origin: "https://www.orosvc.com",
    lookup: async () => ({ jobId: "job-1", business: "emoro", statusNow: "Contacting Tenant 1" }),
    pause: async (_jobId, _chaseId, status) => {
      paused.push(status);
    },
    resume: async () => {},
    send: async (method, body) => {
      sent.push({ method, body });
      return true;
    },
  });
  assert.equal(result, "paused");
  assert.deepEqual(paused, ["In Progress (Waiting)"]);
  assert.equal(sent.some((call) => call.method === "sendMessage"), false);
  const waitEdit = sent.find((call) => call.method === "editMessageText")?.body;
  assert.match(String(waitEdit?.text), /14/);
  assert.equal(String(waitEdit?.text).includes("https://"), false);
  assert.equal(waitEdit?.disable_web_page_preview, true);
  const waitRows = (waitEdit?.reply_markup as { inline_keyboard: { text: string; url?: string }[][] }).inline_keyboard;
  assert.equal(waitRows[0]?.[0]?.text, "选跟进日期");
  assert.match(waitRows[0]?.[0]?.url ?? "", /\/chase\/wait\//);
  assert.equal(waitRows[1]?.[0]?.text, "可以开工 / Resume");
  const cron = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")) as { crons: { path: string }[] };
  assert.equal(cron.crons.length, 1);
  assert.deepEqual(cron.crons.map(row => row.path), ["/api/platform/chase/check?feedback=1"]);
});
