import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Query } from "@/lib/jobs/queries";
import { runChaseNag } from "@/lib/job-status/chase";
import { runReminderCheck } from "@/lib/job-status/reminders";
import { waitPageLine, waitSavedMessage } from "@/lib/job-status/wait-copy";
import { applyCalendarPlan } from "@/lib/platform/calendar/write";
import { isTestJob, skippedNotTest, testOnlyJobs } from "@/lib/platform/test-job";

const secret = "chase-secret-value";
const chaseEnv = {
  CHASE_REMINDERS_ENABLED: "1",
  TELEGRAM_BOT_TOKEN: "test-token",
  TELEGRAM_ALERT_CHAT_ID: "99",
  TELEGRAM_WEBHOOK_SECRET: secret,
};
const calendarEnv = {
  CALENDAR_SYNC_ENABLED: "1",
  GOOGLE_CALENDAR_CLIENT_ID: "cal-client",
  GOOGLE_CALENDAR_CLIENT_SECRET: "cal-secret",
  GOOGLE_CALENDAR_REFRESH_TOKEN: "refresh-token-value",
};

function listen(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const original = console.info;
  console.info = (...args: unknown[]) => {
    lines.push(args.map((item) => String(item)).join(" "));
  };
  return { lines, restore: () => { console.info = original; } };
}

function calendarPayload(phone: string): Record<string, string> {
  return {
    action: "create",
    calendar: "c_test@group.calendar.google.com",
    summary: "TEST 1 Test Street_Schedule Created",
    location: "TEST 1 Test Street",
    start: "2026-12-04",
    end: "2026-12-05",
    allDay: "true",
    description: "visit",
    colorId: "6",
    reminderMethod: "popup",
    reminderMinutes: "60",
    phone,
  };
}

test("the test mobile accepts the national and international forms", () => {
  assert.equal(testOnlyJobs({}), true);
  assert.equal(testOnlyJobs({ PLATFORM_TEST_ONLY_JOBS: "" }), true);
  assert.equal(testOnlyJobs({ PLATFORM_TEST_ONLY_JOBS: "1" }), true);
  assert.equal(testOnlyJobs({ PLATFORM_TEST_ONLY_JOBS: "0" }), false);
  assert.equal(isTestJob("0430016655"), true);
  assert.equal(isTestJob("0430 016 655"), true);
  assert.equal(isTestJob("+61430016655"), true);
  assert.equal(isTestJob("+61 430 016 655"), true);
  assert.equal(isTestJob("61430016655"), true);
  assert.equal(isTestJob("0400000000"), false);
  assert.equal(isTestJob(""), false);
});

test("calendar writes skip every job except the test mobile", async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return Response.json({ access_token: "ya29.test", id: "evt-new" });
  }) as typeof fetch;
  const heard = listen();
  try {
    const skipped = await applyCalendarPlan(calendarPayload("0400 000 000"), fetchImpl, calendarEnv);
    assert.equal(skipped.action, "skipped");
    assert.equal(skipped.reason, skippedNotTest);
    assert.equal(skipped.created, false);
    assert.equal(calls, 0);
    assert.equal(heard.lines.includes(skippedNotTest), true);
    for (const phone of ["0430016655", "+61430016655", "61430016655", "0430 016 655"]) {
      calls = 0;
      const written = await applyCalendarPlan(calendarPayload(phone), fetchImpl, calendarEnv);
      assert.equal(written.action, "insert", phone);
      assert.equal(written.created, true);
      assert.equal(calls > 0, true);
    }
    calls = 0;
    const open = await applyCalendarPlan(calendarPayload("0400000000"), fetchImpl, { ...calendarEnv, PLATFORM_TEST_ONLY_JOBS: "0" });
    assert.equal(open.action, "insert");
    assert.equal(calls > 0, true);
  } finally {
    heard.restore();
  }
});

test("a chase nag and a key reminder skip a non-test job and send for 0430016655", async () => {
  const now = new Date("2026-12-01T07:00:00.000Z");
  const heard = listen();
  let sends = 0;
  const nag = async (phone: string) => {
    sends = 0;
    return runChaseNag({
      env: chaseEnv,
      now,
      query: (async (text: string) => {
        if (text.startsWith("UPDATE")) return [];
        return [{
          id: "ab".repeat(8),
          step: 1,
          status_snapshot: "Contacting Tenant 0",
          recorded_at: "2026-11-30T06:00:00.000Z",
          phone,
          tenant_name: "Lumi",
          address: "1 Other Street",
          reminded_at: null,
          status_now: "Contacting Tenant 0",
        }];
      }) as Query,
      send: async () => {
        sends += 1;
        return true;
      },
    });
  };
  try {
    const skipped = await nag("0400000000");
    assert.equal(skipped.sent, 0);
    assert.equal(sends, 0);
    assert.equal(heard.lines.includes(skippedNotTest), true);
    const sent = await nag("0430016655");
    assert.equal(sent.sent, 1);
    assert.equal(sends, 1);
    const international = await nag("+61 430 016 655");
    assert.equal(international.sent, 1);
  } finally {
    heard.restore();
  }

  const key = async (phone: string) => {
    sends = 0;
    return runReminderCheck({
      env: chaseEnv,
      now,
      query: (async (text: string) => {
        if (text.includes("platform.job_tenants")) return [{ phone }];
        if (text.includes("c.flow IN ('collect', 'return')")) {
          return [{
            id: "cd".repeat(8),
            flow: "collect",
            job_id: "job-1",
            phone: "",
            when_date: "2026-12-01",
            when_time: "",
            asked_at: null,
            stopped_at: null,
            address: "1 Other Street",
            reminder_paused_at: null,
          }];
        }
        return [];
      }) as Query,
      send: async () => {
        sends += 1;
        return true;
      },
    });
  };
  const heardKeys = listen();
  try {
    const skipped = await key("0400000000");
    assert.equal(skipped.keys, 0);
    assert.equal(sends, 0);
    assert.equal(heardKeys.lines.includes(skippedNotTest), true);
    const sent = await key("61430016655");
    assert.equal(sent.keys, 1);
    assert.equal(sends, 1);
  } finally {
    heardKeys.restore();
  }

  const check = readFileSync(new URL("../src/app/api/platform/chase/check/route.ts", import.meta.url), "utf8");
  assert.match(check, /runReminderCheck/);
  assert.equal(check.includes("sendMessage"), false);
});

test("the wait page says what the calendar write actually did", () => {
  assert.match(waitPageLine({}), /没有写入 Google 日历/);
  assert.match(waitPageLine({ CALENDAR_SYNC_ENABLED: "1" }), /测试工单会写入 Google 日历/);
  assert.equal(waitPageLine({ CALENDAR_SYNC_ENABLED: "1" }).includes("没有写入 Google 日历"), false);
  assert.match(waitPageLine({ CALENDAR_SYNC_ENABLED: "1", PLATFORM_TEST_ONLY_JOBS: "0" }), /会写入 Google 日历/);
  const skipped = waitSavedMessage("2026-12-04", "09:00", { action: "skipped", reason: skippedNotTest });
  assert.match(skipped, /不是测试工单，没有写入 Google/);
  const written = waitSavedMessage("2026-12-04", "09:00", { action: "insert", reason: "inserted" });
  assert.match(written, /已写入 Google 日历/);
  assert.equal(written.includes("没有写入 Google"), false);
  const off = waitSavedMessage("2026-12-04", "", { action: "skipped", reason: "Calendar sync is off." });
  assert.match(off, /没有写入 Google/);
  const page = readFileSync(new URL("../src/app/chase/wait/[token]/page.tsx", import.meta.url), "utf8");
  assert.match(page, /waitPageLine\(process\.env\)/);
  assert.equal(page.includes("没有写入 Google 日历。"), false);
});
