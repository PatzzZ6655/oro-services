import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Query } from "@/lib/jobs/queries";
import { departRedirectTarget } from "@/lib/jobs-app/depart-redirect";
import { suggestTemplates } from "@/lib/sms-templates";
import { skippedNotTest, testJobPhone } from "@/lib/platform/test-job";
import {
  melbourneStart,
  preVisitDue,
  preVisitKeyboard,
  preVisitText,
  proposedPreVisitCron,
  runPreVisitAlerts,
  visibleVisitTenants,
} from "@/lib/job-status/pre-visit";

const start = melbourneStart("2026-12-07", "08:00");
assert.ok(start);
const hourBefore = new Date(start! - 60 * 60 * 1000);
const env = { TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_ALERT_CHAT_ID: "99" };

function row(extra: Record<string, string> = {}) {
  return {
    visit_key: "visit-1",
    job_id: "job-1",
    visit_date: "2026-12-07",
    visit_time: "08:00",
    scheduled_at: "",
    business: "emoro",
    address: "1 Test Street, Richmond VIC 3121",
    status: "In Progress (Scheduled)",
    contact_state: "has_contact",
    tenants: `Lumi\t${testJobPhone}\nVacant\t0400 000 000`,
    alerted_start: "",
    ...extra,
  };
}

test("the hour-before window is 45 to 75 minutes and ignores quiet hours", () => {
  assert.equal(preVisitDue(start!, start! - 60 * 60 * 1000), true);
  assert.equal(preVisitDue(start!, start! - 45 * 60 * 1000), true);
  assert.equal(preVisitDue(start!, start! - 75 * 60 * 1000), true);
  assert.equal(preVisitDue(start!, start! - 44 * 60 * 1000), false);
  assert.equal(preVisitDue(start!, start! - 76 * 60 * 1000), false);
  const early = melbourneStart("2026-12-07", "06:00");
  assert.ok(early);
  assert.equal(preVisitDue(early!, early! - 60 * 60 * 1000), true);
  assert.equal(melbourneStart("2026-12-07", ""), null);
});

test("the message names the time, a maps link without the state, and hides a placeholder tenant", () => {
  assert.deepEqual(visibleVisitTenants([{ name: "Vacant", phone: testJobPhone }, { name: "Lumi", phone: "0400 000 000" }, { name: "Sam", phone: "0430016655" }]).map((tenant) => tenant.name), ["Sam"]);
  const text = preVisitText({
    date: "2026-12-07",
    time: "08:00",
    address: "1 Test Street, Richmond VIC 3121",
    tenants: [{ name: "Lumi", phone: testJobPhone }, { name: "Unknown", phone: "0411 111 111" }],
    status: "In Progress (Scheduled)",
    business: "emoro",
  });
  assert.match(text, /8am/);
  assert.match(text, /1 Test Street, Richmond/);
  assert.equal(text.includes("VIC"), false);
  assert.equal(text.includes("3121"), false);
  assert.match(text, /google\.com\/maps/);
  assert.match(text, new RegExp(testJobPhone));
  assert.equal(text.includes("Unknown"), false);
  assert.match(text, /In Progress \(Scheduled\)/);
  assert.match(text, /Emoro Building/);
  const keys = preVisitKeyboard({ jobId: "job-1" });
  assert.deepEqual(keys.inline_keyboard.map((row) => row.map((button) => button.text)), [["出发 Depart"]]);
  assert.match(keys.inline_keyboard[0]?.[0]?.url ?? "", /\/internal\/sms-reply\?/);
  assert.match(keys.inline_keyboard[0]?.[0]?.url ?? "", /job=job-1/);
  assert.match(keys.inline_keyboard[0]?.[0]?.url ?? "", /depart=1/);
  assert.equal(suggestTemplates("Job Key Appointing", { vacant: true })[0]?.id, "keys");
  assert.equal(JSON.stringify(keys).includes("sendMessage"), false);
});

test("each visit alerts once, a changed time can alert again, and a real phone is skipped", async () => {
  const heard: string[] = [];
  const original = console.info;
  console.info = (line?: unknown) => {
    heard.push(String(line ?? ""));
  };
  try {
    const updates: string[] = [];
    const bodies: Record<string, unknown>[] = [];
    const run = (alerted: string, phone = testJobPhone, time = "08:00") => runPreVisitAlerts({
      env,
      now: hourBefore,
      query: (async (text: string, params?: unknown[]) => {
        if (text.includes("INSERT INTO platform.visit_alerts")) {
          updates.push(String(params?.[2] ?? ""));
          return [];
        }
        return [row({ alerted_start: alerted, visit_time: time, tenants: `Lumi\t${phone}` })];
      }) as Query,
      send: async (_method, body) => {
        bodies.push(body);
        return true;
      },
    });
    const first = await run("");
    assert.equal(first.sent, 1);
    assert.equal(updates[0], "2026-12-07T08:00");
    assert.equal(bodies.length, 1);
    const again = await run("2026-12-07T08:00");
    assert.equal(again.sent, 0);
    const changed = await run("2026-12-07T08:00", testJobPhone, "09:00");
    assert.equal(changed.sent, 0);
    const moved = await runPreVisitAlerts({
      env,
      now: new Date(melbourneStart("2026-12-07", "09:00")! - 60 * 60 * 1000),
      query: (async (text: string) => {
        if (text.includes("INSERT INTO platform.visit_alerts")) return [];
        return [row({ alerted_start: "2026-12-07T08:00", visit_time: "09:00" })];
      }) as Query,
      send: async () => true,
    });
    assert.equal(moved.sent, 1);
    const skipped = await run("", "0400000000");
    assert.equal(skipped.sent, 0);
    assert.equal(heard.includes(skippedNotTest), true);
    const quiet = await runPreVisitAlerts({
      env: {},
      now: hourBefore,
      query: async () => {
        throw new Error("should not query");
      },
      send: async () => true,
    });
    assert.equal(quiet.reason, "unconfigured");
    assert.equal(quiet.sent, 0);
  } finally {
    console.info = original;
  }
});

test("depart on the SMS reply page uses the same Make call and refuses a real job while testing", () => {
  const route = readFileSync(new URL("../src/app/internal/api/sms-reply/depart/route.ts", import.meta.url), "utf8");
  const form = readFileSync(new URL("../src/components/internal/sms-reply-form.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../src/app/jobs/depart/page.tsx", import.meta.url), "utf8");
  assert.match(route, /departJob\(business, job\.jobId\)/);
  assert.match(route, /readSmsJobPage/);
  assert.match(route, /listSmsJobs\(undefined, true, true\)/);
  assert.match(route, /Only a TEST job can depart/);
  assert.equal(route.includes("slack"), false);
  assert.match(form, /出发 Depart/);
  assert.match(form, /const departTarget = selectedJob;/);
  assert.equal(form.includes("linkedJob && (departReady"), false);
  assert.match(form, /Depart text/);
  assert.match(form, /Dictate in Chinese/);
  assert.match(form, /\/internal\/api\/sms-reply\/depart/);
  assert.match(page, /departRedirectTarget/);
});

test("the old Depart address keeps every query value and sets depart", () => {
  assert.equal(
    departRedirectTarget({ job: "job-1", business: "emporo", note: "keep me" }),
    "/internal/sms-reply?job=job-1&business=emporo&note=keep+me&depart=1",
  );
  assert.equal(departRedirectTarget({ job: "job-1", depart: "0" }), "/internal/sms-reply?job=job-1&depart=1");
  assert.equal(departRedirectTarget({ business: ["emoro", "emporo"] }), "/internal/sms-reply?business=emoro&business=emporo&depart=1");
});

test("the visit alert route is cron-safe and is not a Vercel cron", () => {
  const route = readFileSync(new URL("../src/app/api/platform/visit-alert/route.ts", import.meta.url), "utf8");
  const vercel = readFileSync(new URL("../vercel.json", import.meta.url), "utf8");
  assert.match(route, /CRON_SECRET/);
  assert.match(route, /runPreVisitAlerts/);
  assert.equal(route.includes("slack"), false);
  assert.equal(vercel.includes("visit-alert"), false);
  assert.equal(proposedPreVisitCron.enabled, false);
  assert.match(proposedPreVisitCron.path, /\/api\/platform\/visit-alert/);
});
