import assert from "node:assert/strict";
import test from "node:test";
import type { Query } from "@/lib/jobs/queries";
import { chaseBacklog } from "@/lib/job-status/chase";
import { runChaseNag } from "@/lib/job-status/chase";
import { ensurePatAlertSeed, previewPatAlerts } from "@/lib/job-status/pat-alerts";
import { passesTestJobGate, patAlertsRealJobs, patTelegramAllowed, skippedNotTest, testJobPhone } from "@/lib/platform/test-job";

const now = new Date("2026-12-01T07:00:00.000Z");
const real = "0400000000";
const secret = "chase-secret-value";
const nagEnv = {
  CHASE_REMINDERS_ENABLED: "1",
  TELEGRAM_BOT_TOKEN: "test-token",
  TELEGRAM_ALERT_CHAT_ID: "99",
  TELEGRAM_WEBHOOK_SECRET: secret,
  PAT_ALERTS_REAL_JOBS: "1",
};

test("the real-job Telegram flag stays off until it is exactly 1", () => {
  assert.equal(patAlertsRealJobs({}), false);
  assert.equal(patAlertsRealJobs({ PAT_ALERTS_REAL_JOBS: "0" }), false);
  assert.equal(patAlertsRealJobs({ PAT_ALERTS_REAL_JOBS: "1" }), true);
  assert.equal(passesTestJobGate(real), false);
  assert.equal(patTelegramAllowed(real, {}), false);
  assert.equal(patTelegramAllowed(real, { PAT_ALERTS_REAL_JOBS: "1" }), true);
  assert.equal(patTelegramAllowed(testJobPhone, {}), true);
});

test("the first real-job run marks overdue chases and past visits, and does not send them", async () => {
  const updates: string[] = [];
  const query: Query = async (text, params) => {
    if (text.includes("platform.pat_alert_seed") && text.includes("SELECT")) return [] as never[];
    if (text.includes("platform.tenant_chases") && text.includes("SELECT")) {
      return [{
        id: "chase-old",
        job_id: "job-real",
        recorded_at: "2026-11-28T00:00:00.000Z",
        phone: real,
        address: "9 Real Street",
        reminded_at: null,
        status_snapshot: "Contacting Tenant 0",
        status_now: "Contacting Tenant 0",
        flow: "tenant",
      }] as never[];
    }
    if (text.includes("platform.job_visits") && text.includes("SELECT")) {
      return [{
        visit_key: "visit-old",
        job_id: "job-real",
        visit_date: "2026-11-30",
        visit_time: "09:00",
        scheduled_at: "",
        address: "9 Real Street",
        status: "Scheduled",
        tenants: `Sam\t${real}`,
        alerted_start: "",
      }] as never[];
    }
    if (text.startsWith("UPDATE") || text.includes("INSERT INTO platform.visit_alerts") || text.includes("INSERT INTO platform.pat_alert_seed")) {
      updates.push(text);
      return [] as never[];
    }
    return [] as never[];
  };
  const seeded = await ensurePatAlertSeed({ env: { PAT_ALERTS_REAL_JOBS: "1" }, query, now });
  assert.equal(seeded.seeded, true);
  assert.equal(seeded.chases, 1);
  assert.equal(seeded.visits, 1);
  assert.equal(updates.some((sql) => sql.includes("platform.tenant_chases")), true);
  assert.equal(updates.some((sql) => sql.includes("platform.visit_alerts")), true);
  const again = await ensurePatAlertSeed({
    env: { PAT_ALERTS_REAL_JOBS: "1" },
    now,
    query: (async (text: string) => (text.includes("SELECT") ? [{ seeded_at: now.toISOString() }] : [])) as Query,
  });
  assert.equal(again.seeded, false);
  assert.equal(chaseBacklog({ phone: real, flow: "tenant", recordedAt: "2026-11-28T00:00:00.000Z", seededAt: now }), true);
  assert.equal(chaseBacklog({ phone: testJobPhone, flow: "tenant", recordedAt: "2026-11-28T00:00:00.000Z", seededAt: now }), false);
});

test("a real chase that was already due stays quiet, and one that becomes due later can send", async () => {
  const heard: string[] = [];
  const original = console.info;
  console.info = (line?: unknown) => {
    heard.push(String(line ?? ""));
  };
  const sendCount = { n: 0 };
  const run = (recordedAt: string, seededAt: string) => runChaseNag({
    env: nagEnv,
    now,
    query: (async (text: string) => {
      if (text.includes("platform.pat_alert_seed")) return [{ seeded_at: seededAt }];
      if (text.startsWith("UPDATE")) return [];
      return [{
        id: "chase-1",
        job_id: "job-real",
        step: 1,
        status_snapshot: "Contacting Tenant 0",
        recorded_at: recordedAt,
        phone: real,
        tenant_name: "Sam",
        address: "9 Real Street",
        reminded_at: null,
        status_now: "Contacting Tenant 0",
        flow: "tenant",
      }];
    }) as Query,
    send: async () => {
      sendCount.n += 1;
      return true;
    },
  });
  try {
    sendCount.n = 0;
    const backlog = await run("2026-11-28T00:00:00.000Z", now.toISOString());
    assert.equal(backlog.sent, 0);
    assert.equal(sendCount.n, 0);
    sendCount.n = 0;
    const later = await run("2026-11-30T06:00:00.000Z", "2026-11-29T00:00:00.000Z");
    assert.equal(later.sent, 1);
    assert.equal(sendCount.n, 1);
    sendCount.n = 0;
    const off = await runChaseNag({
      env: { ...nagEnv, PAT_ALERTS_REAL_JOBS: "0" },
      now,
      query: (async () => [{
        id: "chase-1",
        step: 1,
        status_snapshot: "Contacting Tenant 0",
        recorded_at: "2026-11-30T06:00:00.000Z",
        phone: real,
        tenant_name: "Sam",
        address: "9 Real Street",
        reminded_at: null,
        status_now: "Contacting Tenant 0",
        flow: "tenant",
      }]) as Query,
      send: async () => {
        sendCount.n += 1;
        return true;
      },
    });
    assert.equal(off.sent, 0);
    assert.equal(sendCount.n, 0);
    assert.equal(heard.includes(skippedNotTest), true);
  } finally {
    console.info = original;
  }
});

test("dry-run lists real jobs for now and the next day without sending or seeding", async () => {
  let sends = 0;
  let writes = 0;
  const preview = await previewPatAlerts({
    env: {},
    now,
    query: (async (text: string) => {
      if (text.includes("INSERT") || text.startsWith("UPDATE")) {
        writes += 1;
        return [];
      }
      if (text.includes("platform.pat_alert_seed")) return [];
      if (text.includes("platform.tenant_chases")) {
        return [
          {
            id: "old",
            job_id: "job-old",
            recorded_at: "2026-11-20T00:00:00.000Z",
            phone: real,
            address: "1 Old Street",
            reminded_at: null,
            status_snapshot: "Contacting Tenant 1",
            status_now: "Contacting Tenant 1",
            flow: "tenant",
          },
          {
            id: "soon",
            job_id: "job-soon",
            recorded_at: "2026-12-01T00:00:00.000Z",
            phone: real,
            address: "2 Soon Street",
            reminded_at: null,
            status_snapshot: "Contacting Tenant 0",
            status_now: "Contacting Tenant 0",
            flow: "tenant",
          },
          {
            id: "test",
            job_id: "job-test",
            recorded_at: "2026-11-30T06:00:00.000Z",
            phone: testJobPhone,
            address: "1 Test Street",
            reminded_at: null,
            status_snapshot: "Contacting Tenant 0",
            status_now: "Contacting Tenant 0",
            flow: "tenant",
          },
        ];
      }
      return [
        {
          visit_key: "visit-now",
          job_id: "job-visit",
          visit_date: "2026-12-01",
          visit_time: "19:00",
          scheduled_at: "",
          address: "3 Visit Street",
          status: "Scheduled",
          tenants: `Sam\t${real}`,
          alerted_start: "",
        },
        {
          visit_key: "visit-later",
          job_id: "job-later",
          visit_date: "2026-12-01",
          visit_time: "23:00",
          scheduled_at: "",
          address: "4 Later Street",
          status: "In Progress (Scheduled)",
          tenants: `Sam\t${real}`,
          alerted_start: "",
        },
      ];
    }) as Query,
  });
  assert.equal(preview.patAlertsRealJobs, false);
  assert.equal(preview.seeded, false);
  assert.equal(preview.suppressed.chases, 1);
  assert.equal(sends, 0);
  assert.equal(writes, 0);
  assert.equal(preview.now.some((item) => item.address === "1 Old Street"), false);
  assert.equal(preview.now.some((item) => item.address === "1 Test Street"), false);
  assert.equal(preview.next24h.some((item) => item.jobId === "job-soon" && item.reason.includes("24 hours")), true);
  assert.equal(preview.now.some((item) => item.kind === "visit" && item.address === "3 Visit Street"), true);
  assert.equal(preview.next24h.some((item) => item.address === "4 Later Street"), true);
});
