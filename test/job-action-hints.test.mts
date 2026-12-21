import assert from "node:assert/strict";
import test from "node:test";

import { actionHints, actionHint, bookingSaveHint } from "@/lib/job-action-hints";

test("every action hint is one short line and stays inside this app", () => {
  const ids = Object.keys(actionHints);
  assert.ok(ids.length >= 20);
  for (const id of ids) {
    const text = actionHint(id as keyof typeof actionHints);
    assert.ok(text.length > 0 && text.length <= 40, id);
    assert.equal(/[\u4e00-\u9fff]/.test(text), true, id);
    assert.equal(/make|notion/i.test(text), false, id);
    assert.equal(text.includes("\n"), false, id);
  }
});

test("the booking hint matches the calendar and the email for a test job and a real job", () => {
  const cases = [
    { kind: "confirm" as const, testJob: true, calendar: true, mail: true, text: "测试工单：写入日历，只发测试邮箱。" },
    { kind: "confirm" as const, testJob: false, calendar: true, mail: true, text: "记下时间。写入日历并发送预约邮件。" },
    { kind: "cancel" as const, testJob: true, calendar: true, mail: true, text: "测试工单：从日历删除，可发测试信。" },
    { kind: "cancel" as const, testJob: false, calendar: true, mail: true, text: "取消预约。从日历删除。不发邮件。" },
    { kind: "confirm" as const, testJob: false, calendar: false, mail: false, text: "记下时间。不写日历，不发邮件。" },
  ];
  for (const item of cases) {
    const text = bookingSaveHint(item);
    assert.equal(text, item.text);
    assert.ok(text.length <= 40);
    assert.equal(/make|notion/i.test(text), false);
  }
  assert.equal(actionHint("bookConfirm").includes("不写日历，不自动发邮件"), false);
  assert.equal(actionHint("bookCancel").includes("不写日历，不自动发邮件"), false);
  assert.equal(actionHint("visitForLive").includes("等开关"), false);
  assert.equal(actionHint("visitNotifyLive").includes("等开关"), false);
  assert.match(actionHint("visitNotifyLive"), /勾上才发/);
});
