import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { signedCallback } from "@/lib/job-status/chase";
import { callbackFamily } from "@/lib/job-status/telegram-dispatch";
import type { Query } from "@/lib/jobs/queries";
import { pmReviewAlertText, pmReviewBand, pmReviewLetter, pmReviewSubject, nativePmReviewAllowed } from "@/lib/platform/pm-review/plan";
import { flushPmReviewEmails, placePmReview, sendAskedPmReview, type PmReviewMail } from "@/lib/platform/pm-review/run";

const evening = new Date("2026-12-07T07:00:00.000Z");
const morning = new Date("2026-12-06T23:00:00.000Z");
const secret = "0123456789abcdef";
const env = { PLATFORM_NATIVE_PM_REVIEW_EMAIL: "1", INTERNAL_SESSION_SECRET: secret, TELEGRAM_WEBHOOK_SECRET: secret };

function memoryQuery(): Query {
  const rows = new Map<string, Record<string, unknown>>();
  return (async (text: string, params: unknown[] = []) => {
    if (text.includes("CREATE TABLE")) return [];
    if (text.startsWith("INSERT")) {
      const id = String(params[0]);
      if (rows.has(id)) return [];
      rows.set(id, {
        job_id: id,
        business: params[1],
        status: params[2],
        score: params[3],
        comment: params[4],
        subject: params[5],
        body: params[6],
        reply_to: params[7],
        callback_id: params[8],
      });
      return [{ job_id: id }];
    }
    if (text.includes("SET status = 'sending'")) {
      const row = rows.get(String(params[0]));
      if (!row || row.status !== "queued") return [];
      row.status = "sending";
      return [row];
    }
    if (text.includes("SET status = 'queued'")) {
      const row = [...rows.values()].find((item) => item.job_id === params[0] || item.callback_id === params[0]) ?? rows.get(String(params[0]));
      if (row && (row.status === "sending" || row.status === "asked")) row.status = "queued";
      return [];
    }
    if (text.includes("SET status = 'held'")) {
      const row = rows.get(String(params[0]));
      if (row) row.status = "held";
      return [];
    }
    if (text.includes("SET status = 'sent'")) {
      const row = rows.get(String(params[0]));
      if (row) row.status = "sent";
      return [];
    }
    if (text.includes("callback_id =")) {
      return [...rows.values()].filter((row) => row.callback_id === params[0]);
    }
    if (text.includes("status = 'queued'")) {
      return [...rows.values()].filter((row) => row.status === "queued");
    }
    if (text.startsWith("SELECT")) {
      const row = rows.get(String(params[0]));
      return row ? [row] : [];
    }
    return [];
  }) as Query;
}

const facts = {
  jobId: "42f91037f9ca8100a6aad3485b787543",
  business: "emoro" as const,
  address: "99 Native Test St, Testville",
  phones: ["0430016655"],
  vacant: false,
  pmEmail: "pm@agency.test",
  scheduleReply: "",
};

test("the property-manager review flag is off unless it is exactly 1, and only the test phone is allowed", () => {
  assert.equal(nativePmReviewAllowed(["0430016655"], {}), false);
  assert.equal(nativePmReviewAllowed(["0411111111"], env), false);
  assert.equal(nativePmReviewAllowed(["0430016655"], env), true);
  assert.equal(pmReviewBand(5), "none");
  assert.equal(pmReviewBand(6), "ask");
  assert.equal(pmReviewBand(7), "ask");
  assert.equal(pmReviewBand(8), "auto");
  const letter = pmReviewLetter({ address: facts.address, score: 8, comment: "The tap is fixed.", link: "https://www.orosvc.com/review/token", business: "emoro" });
  assert.equal(letter.text, "Hi,\n\nThe tenant at 99 Native Test St, Testville scored 8/10.\n\nThe tap is fixed.\n\nYou can read it here:\nhttps://www.orosvc.com/review/token\n\nKind regards,\nEmoro Building");
  assert.equal(letter.text.includes("Google"), false);
  assert.equal(letter.text.includes("within"), false);
  assert.equal(pmReviewSubject(facts.address, ""), "99 Native Test St, Testville_Schedule Created");
  assert.equal(pmReviewSubject(facts.address, "<sched@mail>"), "Re: 99 Native Test St, Testville_Schedule Created");
  const alert = pmReviewAlertText({ address: facts.address, score: 6, comment: "Fine" });
  assert.match(alert, /⭐ <b>Share this review<\/b>/);
  assert.equal(alert.split("\n").length, 3);
});

test("a 6 asks Pat and does not mail, and an 8 outside the window queues for one flush to the test inbox", async () => {
  const query = memoryQuery();
  const sent: PmReviewMail[] = [];
  const alerts: string[] = [];
  const mail = async (message: PmReviewMail) => {
    sent.push(message);
    return { sent: true, messageId: "<done@test>" };
  };
  const asked = await placePmReview({
    ...facts,
    score: 6,
    comment: "Fine",
    env,
    now: morning,
    query,
    mail,
    alert: async (text) => {
      alerts.push(text);
      return true;
    },
  });
  assert.equal(asked.status, "asked");
  assert.equal(sent.length, 0);
  assert.equal(alerts.length, 1);
  const again = await placePmReview({ ...facts, score: 9, comment: "Later", env, now: morning, query, mail, alert: async () => true });
  assert.equal(again.status, "already");
  assert.equal(sent.length, 0);

  const queued = await placePmReview({
    ...facts,
    jobId: "job-eight-00000000000000000001",
    score: 8,
    comment: "The tap is fixed.",
    scheduleReply: "<sched@mail.example>",
    env,
    now: evening,
    query,
    mail,
  });
  assert.equal(queued.status, "queued");
  assert.equal(sent.length, 0);
  const dry = await flushPmReviewEmails({ dryRun: true, query, mail });
  assert.equal(dry.sent, 0);
  const flushed = await flushPmReviewEmails({ dryRun: false, query, mail });
  assert.equal(flushed.sent, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.to, "zhuyubskl@gmail.com");
  assert.equal(sent[0]?.cc, undefined);
  assert.equal(sent[0]?.inReplyTo, "<sched@mail.example>");
  assert.equal(sent[0]?.subject, "Re: 99 Native Test St, Testville_Schedule Created");
  assert.match(sent[0]?.text ?? "", /scored 8\/10/);
  const second = await flushPmReviewEmails({ dryRun: false, query, mail });
  assert.equal(second.sent, 0);
  const page = readFileSync(new URL("../vercel.json", import.meta.url), "utf8");
  assert.equal(page.includes("pm-review-flush"), false);
  assert.equal(callbackFamily(signedCallback("ps", "ab".repeat(8), secret)), "pm-review");
});

test("a vacant job and a real phone are not emailed", async () => {
  let wrote = false;
  const query: Query = async (text) => {
    if (text.startsWith("INSERT") || text.startsWith("UPDATE")) wrote = true;
    return [];
  };
  const vacant = await placePmReview({ ...facts, vacant: true, score: 9, comment: "", env, now: morning, query });
  const stranger = await placePmReview({ ...facts, phones: ["0411111111"], score: 9, comment: "", env, now: morning, query });
  const noPm = await placePmReview({ ...facts, pmEmail: "", score: 9, comment: "", env, now: morning, query });
  assert.equal(vacant.status, "skipped");
  assert.equal(stranger.status, "refused");
  assert.equal(noPm.status, "skipped");
  assert.equal(wrote, false);
  const askedQuery = memoryQuery();
  await placePmReview({
    ...facts,
    jobId: "job-button-0000000000000000001",
    score: 7,
    comment: "",
    env,
    now: morning,
    query: askedQuery,
    alert: async () => true,
  });
  const found = await askedQuery<Record<string, string>>(`SELECT callback_id FROM platform.pm_review_emails WHERE callback_id = $1`, ["unused"]);
  assert.equal(found.length, 0);
  const row = await askedQuery<{ callback_id: string }>(`SELECT job_id, callback_id FROM platform.pm_review_emails WHERE job_id = $1`, ["job-button-0000000000000000001"]);
  const result = await sendAskedPmReview({ callbackId: row[0]?.callback_id ?? "", query: askedQuery, mail: async (message) => ({ sent: true, messageId: message.to }) });
  assert.equal(result, "sent");
});
