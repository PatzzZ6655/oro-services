import assert from "node:assert/strict";
import test from "node:test";
import { jobsThreadId, postTelegram, withJobsThread } from "@/lib/job-status/chase";

test("a jobs topic id is added only to sendMessage when the env is a number", async () => {
  const previous = process.env.TELEGRAM_JOBS_THREAD_ID;
  delete process.env.TELEGRAM_JOBS_THREAD_ID;
  assert.equal(jobsThreadId(), undefined);
  assert.equal(jobsThreadId(""), undefined);
  assert.equal(jobsThreadId("nope"), undefined);
  assert.equal(jobsThreadId("12.5"), undefined);
  assert.deepEqual(withJobsThread("sendMessage", { chat_id: "99", text: "hi" }), { chat_id: "99", text: "hi" });
  assert.deepEqual(withJobsThread("answerCallbackQuery", { callback_query_id: "q", text: "ok" }, 42), { callback_query_id: "q", text: "ok" });

  process.env.TELEGRAM_JOBS_THREAD_ID = " 88 ";
  assert.equal(jobsThreadId(), 88);
  assert.deepEqual(withJobsThread("sendMessage", { chat_id: "99", text: "hi" }), { chat_id: "99", text: "hi", message_thread_id: 88 });

  const seen: { url: string; body: string }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), body: String(init?.body ?? "") });
    return new Response("ok");
  }) as typeof fetch;
  try {
    const posted = await postTelegram("test-token", "sendMessage", { chat_id: "99", text: "hi" }, fetchImpl);
    assert.equal(posted, true);
    assert.equal(seen[0]?.url, "https://api.telegram.org/bottest-token/sendMessage");
    assert.equal(seen[0]?.body, JSON.stringify({ chat_id: "99", text: "hi", message_thread_id: 88 }));
    await postTelegram("test-token", "answerCallbackQuery", { callback_query_id: "q", text: "ok" }, fetchImpl);
    assert.equal(seen[1]?.body, JSON.stringify({ callback_query_id: "q", text: "ok" }));
    delete process.env.TELEGRAM_JOBS_THREAD_ID;
    await postTelegram("test-token", "sendMessage", { chat_id: "99", text: "hi" }, fetchImpl);
    assert.equal(seen[2]?.body, JSON.stringify({ chat_id: "99", text: "hi" }));
    assert.equal(seen[2]?.body.includes("message_thread_id"), false);
  } finally {
    if (previous === undefined) delete process.env.TELEGRAM_JOBS_THREAD_ID;
    else process.env.TELEGRAM_JOBS_THREAD_ID = previous;
  }
});
