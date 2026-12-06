import assert from "node:assert/strict";
import test from "node:test";
import { postTelegram, stripTelegramHtml } from "@/lib/job-status/chase";
import { applyHandledCallback, handledLine, textWithHandled } from "@/lib/job-status/telegram-dispatch";

const now = new Date("2026-12-01T01:30:00.000Z");

function update(chatId: number, text: string, entities?: unknown) {
  return {
    callback_query: {
      id: "q1",
      data: "hd.chase.ref-1",
      message: { message_id: 7, text, entities, chat: { id: chatId } },
    },
  };
}

test("hd. keeps entities, is idempotent, and rejects another chat", async () => {
  assert.match(handledLine(now), /^✅ 已处理 \d{2}:\d{2}$/);
  const entities = [{ type: "text_link", offset: 0, length: 4, url: "https://www.orosvc.com/jobs/depart?job=1" }];
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const send = async (method: string, body: Record<string, unknown>) => {
    calls.push({ method, body });
    return true;
  };
  const first = await applyHandledCallback({
    update: update(99, "Hello link", entities),
    expectedChatId: "99",
    now,
    send,
  });
  assert.equal(first, "handled");
  assert.equal(calls[0]?.method, "answerCallbackQuery");
  const edit = calls[1]?.body;
  assert.equal(calls[1]?.method, "editMessageText");
  assert.equal(edit?.text, `Hello link\n${handledLine(now)}`);
  assert.deepEqual(edit?.entities, entities);
  assert.equal(edit?.disable_web_page_preview, true);
  assert.deepEqual(edit?.reply_markup, { inline_keyboard: [] });
  calls.length = 0;
  const again = await applyHandledCallback({
    update: update(99, textWithHandled("Hello link", now), entities),
    expectedChatId: "99",
    now: new Date("2026-12-01T05:00:00.000Z"),
    send,
  });
  assert.equal(again, "handled");
  assert.equal(calls[1]?.body.text, textWithHandled("Hello link", now));
  assert.equal(String(calls[1]?.body.text).split("✅ 已处理").length, 2);
  calls.length = 0;
  const rejected = await applyHandledCallback({
    update: update(5, "Hello"),
    expectedChatId: "99",
    now,
    send,
  });
  assert.equal(rejected, "chat");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.body.text, "未授权");
});

test("HTML that Telegram cannot parse is sent once more as plain text", async () => {
  const seen: Record<string, unknown>[] = [];
  const logs: string[] = [];
  const original = console.info;
  console.info = (line?: unknown) => {
    logs.push(String(line ?? ""));
  };
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    seen.push(body);
    if (seen.length === 1) {
      return new Response(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: can't parse entities: Unsupported start tag" }), { status: 400 });
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: 44 } }), { status: 200 });
  }) as typeof fetch;
  try {
    const posted = await postTelegram(
      "test-token",
      "sendMessage",
      { chat_id: "99", text: "Hi <b>Pat</b>", parse_mode: "HTML" },
      fetchImpl,
      { disable_notification: true, reply_markup: { inline_keyboard: [] } },
    );
    assert.equal(posted, true);
    assert.equal(seen[0]?.parse_mode, "HTML");
    assert.equal(seen[0]?.disable_notification, true);
    assert.deepEqual(seen[0]?.reply_markup, { inline_keyboard: [] });
    assert.equal(seen[1]?.text, "Hi Pat");
    assert.equal(seen[1]?.parse_mode, undefined);
    assert.equal(stripTelegramHtml("Hi <b>Pat</b>"), "Hi Pat");
    assert.equal(logs.includes("telegram sendMessage message_id=44"), true);
  } finally {
    console.info = original;
  }
});
