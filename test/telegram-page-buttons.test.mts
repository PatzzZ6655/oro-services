import assert from "node:assert/strict";
import test from "node:test";
import {
  applyChaseCallback,
  chaseCallback,
  chaseKeyboard,
  chasePageTtlMs,
  readChasePageToken,
  signedCallback,
  type ChaseContact,
} from "@/lib/job-status/chase";
import { keyCheckKeyboard, vacantKeyboard } from "@/lib/job-status/keys";
import { readFileSync } from "node:fs";
import { applyOpportunityCallback } from "@/lib/job-status/opportunity-remind";
import { applyResolveCallback, signedCallbackData } from "@/lib/platform/feedback/telegram";
import {
  applyHandledCallback,
  applyKeyCallback,
  applyWaitCallback,
  stampHandledMessage,
} from "@/lib/job-status/telegram-dispatch";

const secret = "chase-secret-value";
const id = "ab".repeat(8);
const now = Date.parse("2026-12-20T03:00:00.000Z");
const reminder = "联系租客 · 第 1 次还没回\n60 Leeds St, Doncaster East\n租客：Kim Ooi\n电话：+61406007532";

type Call = { method: string; body: Record<string, unknown> };

function chase(): ChaseContact {
  return {
    jobId: "43891037f9ca8121b7b9e9f32b015eb6",
    step: 1,
    statusSnapshot: "Contacting Tenant 1",
    phone: "+61406007532",
    tenantName: "Kim Ooi",
    address: "60 Leeds St, Doncaster East",
    brand: "Emoro Building",
    pmEmail: "pm@example.com",
    threadId: "thread-1",
    subject: "Repair Request",
  };
}

function tap(data: string, text = reminder) {
  return { callback_query: { id: "q1", data, message: { message_id: 21, text, chat: { id: 99 } } } };
}

function recorder() {
  const calls: Call[] = [];
  return {
    calls,
    send: async (method: string, body: Record<string, unknown>) => {
      calls.push({ method, body });
      return true;
    },
  };
}

function editOf(calls: Call[]) {
  return calls.find((call) => call.method === "editMessageText")?.body;
}

function buttonsOf(body: Record<string, unknown> | undefined) {
  return ((body?.reply_markup as { inline_keyboard?: { text: string; url?: string; callback_data?: string }[][] } | undefined)?.inline_keyboard ?? []).flat();
}

function assertNoFollowUpUrl(calls: Call[]) {
  assert.equal(calls.some((call) => call.method === "sendMessage"), false);
  for (const call of calls) {
    if (call.method !== "editMessageText") continue;
    const text = String(call.body.text ?? "");
    assert.equal(/\/jobs\/schedule\?|\/chase\//.test(text), false, "edited reminder text still contains a page URL");
  }
}

test("chase reminder buttons stay callbacks so a later tap can mint a fresh page link", () => {
  const keys = chaseKeyboard(id, secret).inline_keyboard.flat();
  assert.deepEqual(keys.map((button) => button.text), ["还没回", "已回复，时间待确定", "约好了"]);
  assert.equal(keys.every((button) => "callback_data" in button && !("url" in button)), true);
});

test("约好了 stops the chase and puts a schedule button on the original reminder", async () => {
  const rec = recorder();
  let stopped = false;
  const result = await applyChaseCallback({
    update: tap(chaseCallback("book", id, secret)),
    secret,
    expectedChatId: "99",
    origin: "https://www.orosvc.com",
    now,
    lookup: async () => chase(),
    onBook: async () => {
      stopped = true;
    },
    send: rec.send,
  });
  assert.equal(result, "book");
  assert.equal(stopped, true);
  assertNoFollowUpUrl(rec.calls);
  const edit = editOf(rec.calls);
  assert.match(String(edit?.text), /联系租客 · 第 1 次还没回/);
  assert.match(String(edit?.text), /✅ 已处理/);
  assert.equal(edit?.disable_web_page_preview, true);
  const button = buttonsOf(edit)[0];
  assert.equal(button?.text, "约好了");
  assert.match(button?.url ?? "", /^https:\/\/www\.orosvc\.com\/jobs\/schedule\?job=43891037f9ca8121b7b9e9f32b015eb6&t=/);
  const token = decodeURIComponent(new URL(button?.url ?? "").searchParams.get("t") ?? "");
  assert.equal(readChasePageToken(token, secret, now + chasePageTtlMs - 1)?.kind, "book");
  assert.equal(readChasePageToken(token, secret, now + chasePageTtlMs + 1), null);
});

test("还没回 puts a next-step button on the original reminder", async () => {
  const rec = recorder();
  const result = await applyChaseCallback({
    update: tap(chaseCallback("next", id, secret)),
    secret,
    expectedChatId: "99",
    origin: "https://www.orosvc.com",
    now,
    lookup: async () => chase(),
    send: rec.send,
  });
  assert.equal(result, "next");
  assertNoFollowUpUrl(rec.calls);
  const button = buttonsOf(editOf(rec.calls))[0];
  assert.equal(button?.text, "还没回");
  assert.match(button?.url ?? "", /\/chase\/next\//);
});

test("已回复，时间待确定 records the reply and does not open a page", async () => {
  const rec = recorder();
  let replied = false;
  const result = await applyChaseCallback({
    update: tap(chaseCallback("replied", id, secret)),
    secret,
    expectedChatId: "99",
    origin: "https://www.orosvc.com",
    lookup: async () => chase(),
    onReplied: async () => {
      replied = true;
    },
    send: rec.send,
  });
  assert.equal(result, "replied");
  assert.equal(replied, true);
  assertNoFollowUpUrl(rec.calls);
  assert.equal(editOf(rec.calls), undefined);
  await stampHandledMessage({ update: tap(chaseCallback("replied", id, secret)), expectedChatId: "99", now: new Date(now), send: rec.send });
  const edit = editOf(rec.calls);
  assert.match(String(edit?.text), /✅ 已处理/);
  assert.deepEqual(edit?.reply_markup, { inline_keyboard: [] });
});

test("already-sent chase callbacks still avoid a new URL message", async () => {
  const rec = recorder();
  const existing = chaseKeyboard(id, secret).inline_keyboard[2]?.[0]?.callback_data ?? "";
  assert.match(existing, /^cb\./);
  await applyChaseCallback({
    update: tap(existing),
    secret,
    expectedChatId: "99",
    origin: "https://www.orosvc.com",
    now,
    lookup: async () => chase(),
    send: rec.send,
  });
  assertNoFollowUpUrl(rec.calls);
  assert.equal(buttonsOf(editOf(rec.calls))[0]?.text, "约好了");
});

test("key page buttons edit the original reminder and collected only records the status", async () => {
  const cases: { prefix: string; flow: string; text: string; label: string; path: string; reason: string }[] = [
    { prefix: "kc", flow: "vacant", text: "空置工单\n60 Leeds St", label: "收钥匙", path: "/chase/when/", reason: "collect" },
    { prefix: "kl", flow: "vacant", text: "空置工单\n60 Leeds St", label: "联系房东", path: "/chase/landlord/", reason: "landlord" },
    { prefix: "ky", flow: "return", text: "钥匙还了吗？\n60 Leeds St", label: "还了", path: "/chase/draft/", reason: "draft" },
    { prefix: "kn", flow: "collect", text: "钥匙拿到了吗？\n60 Leeds St", label: "还没有", path: "/chase/when/", reason: "reschedule" },
    { prefix: "kt", flow: "collect", text: "钥匙拿到了吗？\n60 Leeds St", label: "改时间", path: "/chase/when/", reason: "reschedule" },
    { prefix: "kt", flow: "return", text: "钥匙要还了\n60 Leeds St", label: "选还钥匙时间", path: "/chase/when/", reason: "reschedule" },
  ];
  for (const row of cases) {
    const rec = recorder();
    const result = await applyKeyCallback({
      update: tap(signedCallback(row.prefix, id, secret), row.text),
      secret,
      expectedChatId: "99",
      origin: "https://www.orosvc.com",
      now,
      lookup: async () => ({ jobId: "job-1", flow: row.flow, address: "60 Leeds St" }),
      saveStatus: async () => {
        throw new Error("page buttons must not change collect status");
      },
      send: rec.send,
    });
    assert.equal(result, row.reason);
    assertNoFollowUpUrl(rec.calls);
    const edit = editOf(rec.calls);
    assert.match(String(edit?.text), /✅ 已处理/);
    const button = buttonsOf(edit)[0];
    assert.equal(button?.text, row.label);
    assert.match(button?.url ?? "", new RegExp(row.path.replaceAll("/", "\\/")));
    const token = (button?.url ?? "").split("/").pop() ?? "";
    assert.equal(readChasePageToken(token, secret, now)?.jobId, "job-1");
  }

  const rec = recorder();
  let saved = "";
  const collected = await applyKeyCallback({
    update: tap(signedCallback("ky", id, secret), "钥匙拿到了吗？\n60 Leeds St"),
    secret,
    expectedChatId: "99",
    origin: "https://www.orosvc.com",
    lookup: async () => ({ jobId: "job-1", flow: "collect", address: "60 Leeds St" }),
    saveStatus: async (_id, status) => {
      saved = status;
    },
    send: rec.send,
  });
  assert.equal(collected, "collected");
  assert.equal(saved, "In Progress");
  assertNoFollowUpUrl(rec.calls);
  assert.equal(editOf(rec.calls), undefined);
});

test("waiting pauses reminders, keeps resume, and resume only records the action", async () => {
  const rec = recorder();
  let paused = "";
  const result = await applyWaitCallback({
    update: tap(signedCallback("kw", id, secret), "钥匙拿到了吗？\n60 Leeds St"),
    secret,
    expectedChatId: "99",
    origin: "https://www.orosvc.com",
    now,
    lookup: async () => ({ jobId: "job-1", business: "emoro", statusNow: "In Progress (Collect Key)" }),
    pause: async (_jobId, _chaseId, status) => {
      paused = status;
    },
    resume: async () => {},
    send: rec.send,
  });
  assert.equal(result, "paused");
  assert.equal(paused, "In Progress (Waiting)");
  assertNoFollowUpUrl(rec.calls);
  const rows = ((editOf(rec.calls)?.reply_markup as { inline_keyboard: { text: string; url?: string; callback_data?: string }[][] }).inline_keyboard);
  assert.equal(rows[0]?.[0]?.text, "选跟进日期");
  assert.match(rows[0]?.[0]?.url ?? "", /\/chase\/wait\//);
  assert.equal(rows[1]?.[0]?.text, "可以开工 / Resume");
  assert.match(rows[1]?.[0]?.callback_data ?? "", /^kr\./);

  const resume = recorder();
  let resumed = "";
  const resumedResult = await applyWaitCallback({
    update: tap(signedCallback("kr", id, secret), "还在等\n60 Leeds St"),
    secret,
    expectedChatId: "99",
    origin: "https://www.orosvc.com",
    lookup: async () => ({ jobId: "job-1", business: "emoro", statusNow: "In Progress (Waiting)" }),
    pause: async () => {},
    resume: async (_jobId, _chaseId, status) => {
      resumed = status;
    },
    send: resume.send,
  });
  assert.equal(resumedResult, "resumed");
  assert.equal(resumed, "In Progress");
  assertNoFollowUpUrl(resume.calls);
  assert.equal(editOf(resume.calls), undefined);
});

test("feedback, handled, and opportunity buttons stay action-only", async () => {
  const resolve = recorder();
  const resolved = await applyResolveCallback({
    update: tap(signedCallbackData(id, secret), "需要跟进\nhttps://www.orosvc.com/internal/platform/feedback"),
    secret,
    expectedChatId: "99",
    lookup: async () => "job-1",
    clear: async () => {},
    send: async (method, body) => {
      resolve.calls.push({ method, body });
    },
  });
  assert.equal(resolved, "resolved");
  assertNoFollowUpUrl(resolve.calls);
  assert.equal(editOf(resolve.calls)?.disable_web_page_preview, true);
  assert.match(String(editOf(resolve.calls)?.text), /✅ 已解决/);

  const handled = recorder();
  const marked = await applyHandledCallback({
    update: { callback_query: { id: "q1", data: "hd.chase.ref-1", message: { message_id: 7, text: "低分", chat: { id: 99 } } } },
    expectedChatId: "99",
    now: new Date(now),
    send: handled.send,
  });
  assert.equal(marked, "handled");
  assertNoFollowUpUrl(handled.calls);
  assert.deepEqual(editOf(handled.calls)?.reply_markup, { inline_keyboard: [] });

  const opportunity = recorder();
  const missed = await applyOpportunityCallback({
    update: tap(signedCallback("od", id, secret), "以后的机会\nhttps://www.orosvc.com/jobs"),
    secret,
    expectedChatId: "99",
    send: opportunity.send,
  });
  assert.equal(missed === "unknown" || missed === "done" || missed === "snoozed", true);
  assertNoFollowUpUrl(opportunity.calls);
  const remind = readFileSync(new URL("../src/lib/job-status/opportunity-remind.ts", import.meta.url), "utf8");
  assert.equal(remind.includes("disable_web_page_preview: true"), true);
  assert.equal(remind.slice(remind.indexOf("applyOpportunityCallback")).includes("sendMessage"), false);
  assert.deepEqual(vacantKeyboard(id, secret, signedCallback).inline_keyboard.flat().map((button) => button.text), ["收钥匙", "联系房东", "PM 让等 / Waiting"]);
  assert.deepEqual(keyCheckKeyboard(id, secret, signedCallback, false).inline_keyboard.flat().map((button) => button.text), ["拿到了", "还没有", "改时间", "PM 让等 / Waiting"]);
  assert.deepEqual(keyCheckKeyboard(id, secret, signedCallback, true).inline_keyboard.flat().map((button) => button.text), ["还了", "还没有", "改时间", "PM 让等 / Waiting"]);
});
