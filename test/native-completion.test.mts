import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { completionHtml, completionSubject, nativeCompletionAllowed, nativeCompletionEnabled } from "@/lib/platform/completion/plan";
import { flushCompletionEmails, queueCompletionEmail, type CompletionMail } from "@/lib/platform/completion/run";
import type { Query } from "@/lib/jobs/queries";

const morning = new Date("2026-12-06T23:00:00.000Z");
const evening = new Date("2026-12-07T07:00:00.000Z");

function memoryQuery(): Query {
  const rows = new Map<string, { status: string; subject: string; html: string; messageId: string; business: string }>();
  const query = (async (text: string, params: unknown[] = []) => {
    if (text.includes("CREATE TABLE")) return [];
    if (text.startsWith("INSERT")) {
      const id = String(params[0]);
      if (!rows.has(id)) rows.set(id, { status: "queued", business: String(params[1]), subject: String(params[2]), html: String(params[3]), messageId: String(params[4]) });
      return [];
    }
    if (text.includes("SET status = 'sending'")) {
      const row = rows.get(String(params[0]));
      if (!row || row.status !== "queued") return [];
      row.status = "sending";
      return [{ job_id: params[0], business: row.business, status: "sending", subject: row.subject, html: row.html, message_id: row.messageId }];
    }
    if (text.includes("SET status = 'queued'")) {
      const row = rows.get(String(params[0]));
      if (row) row.status = "queued";
      return [];
    }
    if (text.includes("SET status = 'sent'")) {
      const row = rows.get(String(params[0]));
      if (row) row.status = "sent";
      return [];
    }
    if (text.includes("status = 'queued' ORDER")) {
      return [...rows.entries()].filter(([, row]) => row.status === "queued").map(([id, row]) => ({
        job_id: id, business: row.business, status: row.status, subject: row.subject, html: row.html, message_id: row.messageId,
      }));
    }
    if (text.startsWith("SELECT")) {
      const row = rows.get(String(params[0]));
      return row ? [{ job_id: params[0], business: row.business, status: row.status, subject: row.subject, html: row.html, message_id: row.messageId }] : [];
    }
    return [];
  }) as Query;
  return query;
}

test("the completion flag is off unless it is exactly 1, and only the test phone is allowed", () => {
  assert.equal(nativeCompletionEnabled({}), false);
  assert.equal(nativeCompletionAllowed(["0430016655"], {}), false);
  assert.equal(nativeCompletionAllowed(["0430016655"], { PLATFORM_NATIVE_COMPLETION_EMAIL: "1" }), true);
  assert.equal(nativeCompletionAllowed(["0411111111"], { PLATFORM_NATIVE_COMPLETION_EMAIL: "1" }), false);
});

test("the completion letter matches Make and has no review link or voucher", () => {
  const html = completionHtml({ business: "emoro", address: "1 Native St & Lane", names: ["Sam Tenant", "Lee"] });
  assert.equal(html, "Hi Sam and Lee,<br><br>The works at <b>1 Native St &amp; Lane</b> are now complete. Thank you very much for your patience and cooperation. If you notice anything or have any questions, just reply to this email.<br><br>Kind regards,<br>Emoro Building");
  const vacant = completionHtml({ business: "emporo", address: "1 Native St", names: [], vacant: true });
  assert.match(vacant, /return the keys to your office/);
  assert.match(vacant, /Emporo Plumbing/);
  assert.equal(html.includes("/rate/"), false);
  assert.equal(html.includes("voucher"), false);
  assert.equal(html.includes("Dear Jean"), false);
  assert.equal(completionSubject("1 Native St", "emoro"), "Re: Repair Request At 1 Native St – Emoro Building");
  assert.equal(completionSubject("104 Vacant Edge St", "emporo", { replyTo: "", vacant: true }), "Repair Request At 104 Vacant Edge St – Emporo Plumbing");
});

test("outside 08:00-16:59 the completion email queues, and the flush sends it once to the test inbox", async () => {
  const query = memoryQuery();
  const sent: CompletionMail[] = [];
  let ticked = 0;
  const mail = async (message: CompletionMail) => {
    sent.push(message);
    return { sent: true, messageId: "<done@test>" };
  };
  const queued = await queueCompletionEmail({
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_COMPLETION_EMAIL: "1" },
    now: evening,
    query,
    mail,
    letter: { jobId: "job-1", business: "emoro", address: "1 Native St", names: ["Sam"], vacant: false, replyTo: "<intro@test>" },
  });
  assert.equal(queued.status, "queued");
  assert.equal(sent.length, 0);
  const dry = await flushCompletionEmails({ dryRun: true, query, mail });
  assert.equal(dry.sent, 0);
  assert.equal(sent.length, 0);
  const flushed = await flushCompletionEmails({
    dryRun: false,
    query,
    mail,
    markEmailed: async () => {
      ticked += 1;
      return true;
    },
  });
  assert.equal(flushed.sent, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.to, "zhuyubskl@gmail.com");
  assert.equal(sent[0]?.cc, undefined);
  assert.equal(sent[0]?.inReplyTo, "<intro@test>");
  assert.equal(ticked, 1);
  const again = await flushCompletionEmails({ dryRun: false, query, mail });
  assert.equal(again.sent, 0);
  assert.equal(sent.length, 1);
  const prompt = readFileSync(new URL("../src/components/internal/sms-reply-form.tsx", import.meta.url), "utf8");
  assert.equal(prompt.includes("First visit. Choose one"), false);
  assert.match(prompt, /Choose one\. Nothing is recorded until you do\./);
  const vercel = readFileSync(new URL("../vercel.json", import.meta.url), "utf8");
  assert.equal(vercel.includes("completion-flush"), false);
});

test("a real phone is not queued", async () => {
  let queried = false;
  const query: Query = async () => {
    queried = true;
    return [];
  };
  const result = await queueCompletionEmail({
    phones: ["0411111111"],
    env: { PLATFORM_NATIVE_COMPLETION_EMAIL: "1" },
    now: morning,
    query,
    letter: { jobId: "job-real", business: "emoro", address: "1 Real St", names: ["Ada"], vacant: false, replyTo: "" },
  });
  assert.equal(result.status, "refused");
  assert.equal(queried, false);
});
