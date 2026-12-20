import assert from "node:assert/strict";
import test from "node:test";
import { chaseReminderText, chaseReminderTidyText, runChaseNag, testChasePhone } from "@/lib/job-status/chase";
import { addressLine, alertTidyEnabled, tidyText, withUrlRow } from "@/lib/job-status/alert-format";
import { preVisitText, preVisitTidyText } from "@/lib/job-status/pre-visit";
import { opportunityReminderTidyText, opportunityTidyLinks } from "@/lib/job-status/opportunity-remind";
import type { Query } from "@/lib/jobs/queries";

test("the tidy flag is off unless TELEGRAM_ALERT_TIDY is set", () => {
  assert.equal(alertTidyEnabled({}), false);
  assert.equal(alertTidyEnabled({ TELEGRAM_ALERT_TIDY: "0" }), false);
  assert.equal(alertTidyEnabled({ TELEGRAM_ALERT_TIDY: "1" }), true);
});

test("tidy text is an emoji bold title plus at most two details, escaped", () => {
  const text = tidyText({ emoji: "📞", title: "A <b> & B", details: ["one", "", "two", "three"] });
  assert.equal(text, "📞 <b>A &lt;b&gt; &amp; B</b>\none\ntwo");
  assert.match(addressLine("12 Example St, Doncaster VIC 3108"), /^📍 <a href="https:\/\/www\.google\.com\/maps[^"]+">12 Example St/);
  const board = withUrlRow({ inline_keyboard: [[{ text: "约好了", callback_data: "cb.x" }]] }, [null, { text: "📍地图", url: "https://maps" }]);
  assert.deepEqual(board.inline_keyboard.map((row) => row.map((b) => b.text)), [["📍地图"], ["约好了"]]);
});

test("chase and visit tidy layouts keep the facts and hide links", () => {
  const chase = chaseReminderTidyText({ step: 2, address: "12 Example St, Doncaster", tenantName: "Jane", phone: "0412 345 678" });
  assert.equal(chase.split("\n").length, 3);
  assert.match(chase, /^📞 <b>联系租客 · 第 2 次还没回<\/b>/);
  assert.match(chase, /👤 Jane · 0412 345 678$/);
  assert.equal(chaseReminderText({ step: 2, address: "12 Example St", tenantName: "Jane", phone: "0412" }).startsWith("联系租客"), true);
  const visit = preVisitTidyText({ time: "14:30", address: "12 Example St, Doncaster", tenants: [{ name: "Jane", phone: "0412 345 678" }], status: "Scheduled", business: "emoro" });
  assert.match(visit, /^⏰ <b>约 1 小时后上门 · 14:30<\/b>/);
  assert.equal(visit.split("\n").length, 3);
  assert.match(preVisitText({ date: "2026-12-21", time: "14:30", address: "12 Example St", tenants: [], status: "", business: "emoro" }), /Monday|December|12/);
  const opp = opportunityReminderTidyText({ address: "12 Example St", suggested: "换水龙头", observed: "" });
  assert.equal(opp.replace(/<a href="[^"]*">/g, "").includes("http"), false);
  assert.deepEqual(opportunityTidyLinks({ jobHref: "https://a", quoteHref: "", noteHref: "https://n", photosHref: "" }).map((b) => b.text), ["工单", "笔记"]);
});

test("a due chase keeps today's message while the flag is off, and restyles it when on", async () => {
  const secret = "chase-secret-value";
  const id = "cd".repeat(8);
  const run = async (extra: Record<string, string>) => {
    const sent: Record<string, unknown>[] = [];
    const result = await runChaseNag({
      env: { CHASE_REMINDERS_ENABLED: "1", TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_ALERT_CHAT_ID: "99", TELEGRAM_WEBHOOK_SECRET: secret, ...extra },
      now: new Date("2026-12-01T07:00:00.000Z"),
      query: (async (text: string) => {
        if (text.startsWith("UPDATE")) return [];
        return [{
          id,
          job_id: "job-1",
          step: 1,
          status_snapshot: "Contacting Tenant 0",
          recorded_at: "2026-11-30T06:00:00.000Z",
          phone: testChasePhone,
          tenant_name: "Lumi",
          address: "TEST 1 Test Street",
          reminded_at: null,
          status_now: "Contacting Tenant 0",
        }];
      }) as Query,
      send: async (_method, body) => {
        sent.push(body);
        return true;
      },
    });
    return { result, body: sent[0] ?? {} };
  };
  const off = await run({ TELEGRAM_ALERT_TIDY: "" });
  assert.equal(off.result.sent, 1);
  assert.equal(off.body.parse_mode, undefined);
  assert.equal(off.body.disable_web_page_preview, true);
  assert.equal(String(off.body.text).startsWith("联系租客"), true);
  assert.equal(JSON.stringify(off.body.reply_markup).includes("📍地图"), false);
  const on = await run({ TELEGRAM_ALERT_TIDY: "1" });
  assert.equal(on.result.sent, 1);
  assert.equal(on.body.parse_mode, "HTML");
  assert.deepEqual(on.body.link_preview_options, { is_disabled: true });
  assert.equal(on.body.disable_notification, undefined);
  assert.match(String(on.body.text), /^📞 <b>联系租客 · 第 1 次还没回<\/b>/);
  const rows = (on.body.reply_markup as { inline_keyboard: { text: string }[][] }).inline_keyboard;
  assert.deepEqual(rows[0]?.map((b) => b.text), ["📍地图", "💬短信"]);
  assert.deepEqual(rows.slice(1).map((row) => row[0]?.text), ["还没回", "已回复，时间待确定", "约好了"]);
});
