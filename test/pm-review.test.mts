import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { Query } from "@/lib/jobs/queries";
import { goodScoreAlert, lowScoreAlert, lowScoreButton, nativePmReviewAllowed, pmReviewBand, pmReviewLetter, pmReviewSubject, tenantThanksLetter } from "@/lib/platform/pm-review/plan";
import { flushPmReviewEmails, placePmReview, type PmReviewMail } from "@/lib/platform/pm-review/run";

const evening = new Date("2026-12-07T07:00:00.000Z");
const morning = new Date("2026-12-06T23:00:00.000Z");
const secret = "0123456789abcdef";
const env = { PLATFORM_NATIVE_PM_REVIEW_EMAIL: "1", INTERNAL_SESSION_SECRET: secret };

function memoryQuery(): Query {
  const rows = new Map<string, Record<string, unknown>>();
  return (async (text: string, params: unknown[] = []) => {
    if (text.includes("CREATE TABLE")) return [];
    if (text.startsWith("INSERT")) {
      const id = String(params[0]);
      if (rows.has(id)) return [];
      if (text.includes("'low'")) {
        rows.set(id, {
          job_id: id, business: params[1], status: "pending", score: params[2], comment: params[3],
          body: params[4], phone: params[5], kind: "low", subject: "", reply_to: "",
          queued_at: "2026-12-06T12:00:00.000Z", reminded_at: null, handled_at: null,
        });
      } else {
        rows.set(id, {
          job_id: id, business: params[1], status: "queued", score: params[2], comment: params[3],
          subject: params[4], body: params[5], reply_to: params[6], kind: params[7], phone: "",
          queued_at: "2026-12-06T12:00:00.000Z", reminded_at: null, handled_at: null,
        });
      }
      return [{ job_id: id }];
    }
    if (text.includes("SET status = 'alerted'")) {
      const row = rows.get(String(params[0]));
      if (row && row.status === "pending") row.status = "alerted";
      return [];
    }
    if (text.includes("SET reminded_at")) {
      const row = rows.get(String(params[0]));
      if (row && !row.reminded_at) row.reminded_at = "2026-12-07T21:05:00.000Z";
      return [];
    }
    if (text.includes("SET status = 'sending'")) {
      const row = rows.get(String(params[0]));
      if (!row || row.status !== "queued") return [];
      row.status = "sending";
      return [row];
    }
    if (text.includes("SET status = 'queued'")) {
      const row = rows.get(String(params[0]));
      if (row && row.status === "sending") row.status = "queued";
      return [];
    }
    if (text.includes("SET status = 'sent'")) {
      const row = rows.get(String(params[0]));
      if (row) row.status = "sent";
      return [];
    }
    if (text.includes("kind = 'low'")) return [...rows.values()].filter((row) => row.kind === "low" && (row.status === "pending" || row.status === "alerted") && !row.handled_at);
    if (text.includes("status = 'queued'")) return [...rows.values()].filter((row) => row.status === "queued");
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
  tenantName: "Sam Tenant",
  tenantEmail: "sam@example.com",
  tenantReply: "",
  scheduleReply: "",
};

test("bands and the two letters stay on the test phone", () => {
  assert.equal(nativePmReviewAllowed(["0430016655"], {}), false);
  assert.equal(nativePmReviewAllowed(["0411111111"], env), false);
  assert.equal(pmReviewBand(5), "none");
  assert.equal(pmReviewBand(6), "tenant");
  assert.equal(pmReviewBand(7), "tenant");
  assert.equal(pmReviewBand(8), "pm");
  const plain = tenantThanksLetter({ name: "Sam Tenant", address: facts.address, comment: "", business: "emoro" });
  assert.equal(plain.text, "Hi Sam,\n\nThank you for taking the time to rate our recent work at 99 Native Test St, Testville. We appreciate your feedback and will keep working to do even better next time.\n\nKind regards,\nEmoro Building");
  const noted = tenantThanksLetter({ name: "Sam", address: facts.address, comment: "The tap is slow.", business: "emporo" });
  assert.match(noted.text, /next time\. We've noted your comments\./);
  assert.match(noted.text, /Kind regards,\nEmporo Plumbing$/);
  assert.equal(plain.text.includes("Google"), false);
  assert.equal(plain.text.includes("within"), false);
  const pm = pmReviewLetter({ address: facts.address, score: 8, comment: "The tap is fixed.", link: "https://www.orosvc.com/review/token", business: "emoro", work: "Replace the kitchen mixer tap." });
  assert.equal(pm.text, "Hi,\n\nJust a quick note to share some great feedback. The tenant at 99 Native Test St, Testville rated our recent work 8/10, and we're really pleased the job went well for them.\n\nWork: Replace the kitchen mixer tap.\n\nTenant's comment: \"The tap is fixed.\"\n\nYou can view the feedback here, and you're welcome to pass it on to the owner:\nhttps://www.orosvc.com/review/token\n\nThanks again for trusting us with this job. We look forward to helping with the next one.\n\nKind regards,\nEmoro Building");
  assert.match(pm.text, /99 Native Test St, Testville/);
  assert.match(pm.text, /Work: Replace the kitchen mixer tap/);
  assert.match(pm.text, /Tenant's comment: "The tap is fixed."/);
  assert.match(pm.text, /8\/10/);
  const fyi = goodScoreAlert({ address: facts.address, score: 9, comment: "The tap is fixed.", work: "Replace the kitchen mixer tap." });
  assert.equal(fyi.split("\n").length, 3);
  assert.match(fyi, /⭐ <b>Good review<\/b>/);
  assert.match(fyi, /9\/10/);
  assert.match(fyi, /The tap is fixed/);
  const noComment = pmReviewLetter({ address: facts.address, score: 9, comment: "  ", link: "https://www.orosvc.com/review/token", business: "emporo" });
  assert.equal(noComment.text.includes("Tenant's comment"), false);
  assert.match(noComment.text, /Kind regards,\nEmporo Plumbing$/);
  assert.equal(pmReviewSubject(facts.address, "<sched@mail>"), "Re: 99 Native Test St, Testville_Schedule Created");
});

test("a 6 thanks the tenant, and an 8 outside the window queues one property-manager letter", async () => {
  const query = memoryQuery();
  const sent: PmReviewMail[] = [];
  const mail = async (message: PmReviewMail) => {
    sent.push(message);
    return { sent: true, messageId: "<done@test>" };
  };
  const thanks = await placePmReview({
    ...facts,
    score: 6,
    comment: "The tap is slow.",
    tenantReply: "<intro@mail.example>",
    env,
    now: evening,
    query,
    mail,
  });
  assert.equal(thanks.status, "queued");
  assert.equal(sent.length, 0);
  const again = await placePmReview({ ...facts, score: 9, comment: "Later", env, now: morning, query, mail });
  assert.equal(again.status, "already");
  const dry = await flushPmReviewEmails({ dryRun: true, query, mail });
  assert.equal(dry.sent, 0);
  const flushed = await flushPmReviewEmails({ dryRun: false, query, mail });
  assert.equal(flushed.sent, 1);
  assert.equal(sent[0]?.to, "zhuyubskl@gmail.com");
  assert.equal(sent[0]?.cc, undefined);
  assert.equal(sent[0]?.inReplyTo, "<intro@mail.example>");
  assert.equal(sent[0]?.subject, "Re: Repair Request At 99 Native Test St, Testville – Emoro Building");
  assert.match(sent[0]?.text ?? "", /We've noted your comments\./);
  assert.equal((sent[0]?.text ?? "").includes("property manager"), false);
  const second = await flushPmReviewEmails({ dryRun: false, query, mail });
  assert.equal(second.sent, 0);

  const pm = await placePmReview({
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
  assert.equal(pm.status, "queued");
  await flushPmReviewEmails({ dryRun: false, query, mail });
  assert.equal(sent[1]?.to, "zhuyubskl@gmail.com");
  assert.equal(sent[1]?.subject, "Re: 99 Native Test St, Testville_Schedule Created");
  assert.match(sent[1]?.text ?? "", /rated our recent work 8\/10/);
  const page = readFileSync(new URL("../vercel.json", import.meta.url), "utf8");
  assert.equal(page.includes("pm-review-flush"), false);
  const source = readFileSync(new URL("../src/lib/platform/pm-review/run.ts", import.meta.url), "utf8");
  assert.equal(source.includes("Send to PM"), false);
});

test("a score of 4 alerts Pat with sound and reminds once the next morning", async () => {
  const query = memoryQuery();
  const alerts: { text: string; sound: true; preview: false; button: string }[] = [];
  const alert = async (message: { text: string; sound: true; preview: false; button: string }) => {
    alerts.push(message);
    return true;
  };
  const first = await placePmReview({ ...facts, score: 4, comment: "Still leaking", phones: ["0430016655"], env, now: morning, query, alert });
  assert.equal(first.status, "alerted");
  assert.equal(alerts[0]?.sound, true);
  assert.equal(alerts[0]?.preview, false);
  assert.equal(alerts[0]?.button, lowScoreButton(facts.jobId));
  assert.equal(alerts[0]?.text, lowScoreAlert({ address: facts.address, score: 4, comment: "Still leaking", phone: "0430016655" }));
  assert.equal(alerts[0]?.text.split("\n").length, 3);
  assert.match(alerts[0]?.text ?? "", /<b>Low score<\/b>/);
  assert.match(alerts[0]?.text ?? "", /<a href="sms:\+61430016655">💬短信<\/a>/);
  assert.equal((alerts[0]?.text ?? "").includes("https://"), true);
  const morningAfter = new Date("2026-12-07T21:05:00.000Z");
  const reminded = await flushPmReviewEmails({ dryRun: false, now: morningAfter, query, alert });
  assert.equal(reminded.reminded, 1);
  assert.match(alerts[1]?.text ?? "", /Low score still open/);
  const twice = await flushPmReviewEmails({ dryRun: false, now: morningAfter, query, alert });
  assert.equal(twice.reminded, 0);
  assert.equal(alerts.length, 2);
});

test("a score of 6 with no tenant email, a vacant 8, and a real phone are not mailed", async () => {
  let wrote = false;
  const query: Query = async (text) => {
    if (text.startsWith("INSERT") || text.startsWith("UPDATE")) wrote = true;
    return [];
  };
  const noTenant = await placePmReview({ ...facts, tenantEmail: "", score: 6, comment: "", env, now: morning, query });
  const vacant = await placePmReview({ ...facts, vacant: true, score: 9, comment: "", env, now: morning, query });
  const stranger = await placePmReview({ ...facts, phones: ["0411111111"], score: 9, comment: "", env, now: morning, query });
  assert.equal(noTenant.status, "skipped");
  assert.equal(vacant.status, "skipped");
  assert.equal(stranger.status, "refused");
  assert.equal(wrote, false);
});
