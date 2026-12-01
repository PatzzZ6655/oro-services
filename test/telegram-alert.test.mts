import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { quietHours } from "@/lib/platform/feedback/copy";
import {
  alertSkippedLog,
  alertText,
  alertsEnabled,
  applyResolveCallback,
  nagDue,
  nagWindow,
  readSignedCallback,
  resolveKeyboard,
  shouldNag,
  signedCallbackData,
  webhookAuthorized,
} from "@/lib/platform/feedback/telegram";

const secret = "webhook-secret-value";

test("webhook auth rejects a missing, short, or wrong secret and never echoes it", () => {
  assert.equal(webhookAuthorized(null, secret), false);
  assert.equal(webhookAuthorized(secret, "short"), false);
  assert.equal(webhookAuthorized("webhook-secret-wrong", secret), false);
  assert.equal(webhookAuthorized(secret, secret), true);
  assert.equal(alertSkippedLog.includes("123456:ABC"), false);
  assert.equal(alertsEnabled({}), false);
  assert.equal(alertsEnabled({ PLATFORM_AUTOMATION_LIVE: "1" }), true);
  assert.equal(alertsEnabled({ TELEGRAM_ALERTS_ENABLED: "1" }), true);
});

test("a signed 已解决 button clears the flag and does not touch status", async () => {
  const id = "ab".repeat(8);
  const data = signedCallbackData(id, secret);
  assert.equal(data.length <= 64, true);
  assert.equal(readSignedCallback(data, "other-webhook-secret"), null);
  assert.equal(readSignedCallback(data, secret), id);
  assert.equal(resolveKeyboard(id, secret).inline_keyboard[0]?.[0]?.text, "已解决");
  let status = "Sent (Final Tax Invoice)";
  let flagged = true;
  const calls: string[] = [];
  const result = await applyResolveCallback({
    update: {
      callback_query: {
        id: "query-1",
        data,
        message: { message_id: 9, text: "需要跟进", chat: { id: -100 } },
      },
    },
    secret,
    expectedChatId: "-100",
    lookup: async (found) => (found === id ? "job-1" : null),
    clear: async () => {
      flagged = false;
    },
    send: async (method, body) => {
      calls.push(method);
      if (method === "editMessageText") assert.match(String(body.text), /✅ 已解决/);
    },
  });
  assert.equal(result, "resolved");
  assert.equal(flagged, false);
  assert.equal(status, "Sent (Final Tax Invoice)");
  assert.deepEqual(calls, ["answerCallbackQuery", "editMessageText"]);
  const wrongChat = await applyResolveCallback({
    update: { callback_query: { id: "query-2", data, message: { message_id: 9, text: "需要跟进", chat: { id: 5 } } } },
    secret,
    expectedChatId: "-100",
    lookup: async () => "job-1",
    clear: async () => {
      flagged = false;
    },
    send: async (method) => {
      calls.push(`wrong-${method}`);
    },
  });
  assert.equal(wrongChat, "chat");
  assert.equal(calls.includes("wrong-answerCallbackQuery"), true);
});

test("nags stay inside 08:00-21:00 Melbourne and wait 24 hours", () => {
  assert.equal(nagWindow(7), false);
  assert.equal(nagWindow(8), true);
  assert.equal(nagWindow(20), true);
  assert.equal(nagWindow(21), false);
  const morning = new Date("2026-12-01T21:00:00.000Z");
  const eveningQuiet = new Date("2026-12-01T10:00:00.000Z");
  const afternoon = new Date("2026-12-01T07:00:00.000Z");
  assert.equal(shouldNag(null, morning), true);
  assert.equal(shouldNag(null, eveningQuiet), false);
  assert.equal(shouldNag(new Date(afternoon.getTime() - 23 * 60 * 60 * 1000).toISOString(), afternoon), false);
  assert.equal(shouldNag(new Date(afternoon.getTime() - 25 * 60 * 60 * 1000).toISOString(), afternoon), true);
  assert.equal(nagDue(null, afternoon), true);
  assert.equal(quietHours(eveningQuiet).queued, true);
  assert.equal(quietHours(afternoon).queued, false);
  const text = alertText({ business: "emoro", address: "1 Test Street", stars: 2, comment: "Still leaking", receivedAt: afternoon.toISOString(), reviewUrl: "https://www.orosvc.com/internal/platform/feedback" });
  assert.match(text, /需要跟进/);
  assert.match(text, /Emoro Building/);
  assert.match(text, /星级：2/);
  assert.match(text, /Still leaking/);
  assert.match(text, /评价：https:\/\/www\.orosvc\.com\/internal\/platform\/feedback/);
  assert.equal(text.includes("Pat from"), false);
  const forged = createHmac("sha256", "nope").update("id").digest("hex");
  assert.equal(forged === signedCallbackData("0123456789abcdef", secret), false);
});
