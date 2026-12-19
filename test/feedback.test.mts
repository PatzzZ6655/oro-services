import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Query } from "@/lib/jobs/queries";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { feedbackAverages, feedbackKind, followUpLetter, leaveFeedbackCopy, lowScoreMax, quietHours, quoteLine, replySubject, scoreKind, slackPreview, testFeedbackJob } from "@/lib/platform/feedback/copy";
import { planFollowUp, restoreFollowUp } from "@/lib/platform/feedback/job-status";
import { applyFollowFlags } from "@/lib/platform-jobs/follow-up";
import { feedbackMatches, markFeedbackQuoted, markFeedbackResolved, saveFeedback } from "@/lib/platform/feedback/store";
import { readFeedbackToken, signFeedbackToken } from "@/lib/platform/feedback/token";

const secret = "test-secret-value-16";
const link = "https://www.orosvc.com/rate/abc";

test("the leave message is from the company and is not sent as Pat", () => {
  const emoro = leaveFeedbackCopy({ business: "emoro", address: testFeedbackJob.address, link });
  assert.match(emoro.sms, /Hi, this is Emoro Building\./);
  assert.match(emoro.sms, /The job at TEST 1 Test Street, Testville is done\. Thanks for your patience\. How did we go\?/);
  assert.match(emoro.email, /How did we go\?\nhttps:\/\/www\.orosvc\.com\/rate\/abc/);
  assert.match(emoro.email, /Kind regards,\nEmoro Building/);
  assert.match(emoro.subject, /^Re: Repair Request At /);
  assert.match(emoro.thread, /one email thread/);
  assert.match(emoro.thread, /Nothing is sent/);
  assert.equal(emoro.sms.includes("Pat"), false);
  assert.equal(emoro.email.includes("Pat"), false);
  assert.equal(emoro.sms.includes("voucher"), false);
  const emporo = leaveFeedbackCopy({ business: "emporo", address: "2 Pipe Lane", link });
  assert.match(emporo.sms, /Emporo Plumbing/);
  assert.equal(emporo.email.includes("Google"), false);
  assert.equal(testFeedbackJob.phone, "0430016655");
  const vacant = leaveFeedbackCopy({ business: "emporo", address: "104 Vacant Edge St", link, reply: false });
  assert.equal(vacant.subject, "Repair Request At 104 Vacant Edge St – Emporo Plumbing");
  assert.match(vacant.thread, /new email/);
  assert.equal(vacant.subject.startsWith("Re:"), false);
});

test("four and five stars can be quoted, three is stored only, and one or two need a follow-up", () => {
  assert.equal(feedbackKind(5), "good");
  assert.equal(feedbackKind(4), "good");
  assert.equal(feedbackKind(3), "mid");
  assert.equal(feedbackKind(2), "follow-up");
  assert.equal(feedbackKind(1), "follow-up");
  assert.equal(lowScoreMax, 5);
  assert.equal(scoreKind(0), "follow-up");
  assert.equal(scoreKind(5), "follow-up");
  assert.equal(scoreKind(6), "mid");
  assert.equal(scoreKind(7), "mid");
  assert.equal(scoreKind(8), "good");
  assert.equal(scoreKind(9), "good");
  assert.equal(scoreKind(10), "good");
  assert.equal(quoteLine(5, "Quick and tidy.", 9), 'Tenant feedback: "Quick and tidy." (9/10)');
  assert.equal(quoteLine(5, "Quick and tidy."), 'Tenant feedback: "Quick and tidy." (5 stars)');
  assert.equal(quoteLine(4, "  "), "Tenant feedback: (4 stars)");
  const slack = slackPreview({ business: "emoro", address: testFeedbackJob.address, stars: 2, comment: "Still leaking" });
  assert.match(slack, /Still leaking/);
  assert.match(slack, /Nothing was posted to Slack/);
  assert.match(slack, /property manager was not told/);
});

test("the rating link signs the test job and rejects a different secret", async () => {
  const token = signFeedbackToken(testFeedbackJob, secret);
  assert.deepEqual(readFeedbackToken(token, secret), {
    jobId: testFeedbackJob.id,
    business: "emoro",
    address: testFeedbackJob.address,
  });
  assert.equal(readFeedbackToken(`${token}x`, secret), null);
  assert.equal(readFeedbackToken(token, "another-secret-value"), null);
  assert.equal(signFeedbackToken(testFeedbackJob, "short"), "");
  const issued = Date.parse("2026-12-01T00:00:00.000Z");
  const fresh = signFeedbackToken(testFeedbackJob, secret, issued);
  assert.deepEqual(readFeedbackToken(fresh, secret, issued + 1000), {
    jobId: testFeedbackJob.id,
    business: "emoro",
    address: testFeedbackJob.address,
  });
  assert.equal(readFeedbackToken(fresh, secret, issued + 91 * 24 * 60 * 60 * 1000), null);
  const legacyBody = Buffer.from(JSON.stringify({ j: testFeedbackJob.id, b: "emoro", a: testFeedbackJob.address }), "utf8").toString("base64url");
  const { createHmac } = await import("node:crypto");
  const legacy = `${legacyBody}.${createHmac("sha256", secret).update(legacyBody).digest("base64url")}`;
  assert.deepEqual(readFeedbackToken(legacy, secret), {
    jobId: testFeedbackJob.id,
    business: "emoro",
    address: testFeedbackJob.address,
  });
});

test("feedback is saved on the test branch, quoting and resolving update that row, and production is refused", async () => {
  const saved: Record<string, unknown>[] = [];
  const query: Query = async <T,>(text: string, params: unknown[] = []): Promise<T[]> => {
    if (text.startsWith("CREATE") || text.startsWith("ALTER")) return [] as T[];
    if (text.startsWith("INSERT")) {
      const jobKey = String(params[1] ?? "").replace(/-/g, "").toLowerCase();
      if (saved.some((item) => item.token_hash === params[8] || String(item.job_id).replace(/-/g, "").toLowerCase() === jobKey)) return [] as T[];
      const row = {
        id: params[0],
        job_id: params[1],
        business: params[2],
        stars: params[3],
        comment: params[4],
        quote_state: params[5],
        follow_state: params[6],
        address: params[7],
        token_hash: params[8],
        score: params[9] ?? null,
        outcome: params[10] ?? "",
        received_at: "2026-12-01T03:00:00.000Z",
      };
      saved.push(row);
      return [row] as T[];
    }
    if (text.includes("replace(lower(job_id)")) return saved.filter((item) => String(item.job_id).replace(/-/g, "").toLowerCase() === params[0]) as T[];
    if (text.includes("token_hash =")) return saved.filter((item) => item.token_hash === params[0] || String(item.job_id).replace(/-/g, "").toLowerCase() === params[1]) as T[];
    if (text.startsWith("UPDATE") && text.includes("quoted")) {
      const row = saved.find((item) => item.id === params[0] && item.quote_state === "unquoted");
      if (!row) return [] as T[];
      row.quote_state = "quoted";
      return [row] as T[];
    }
    if (text.startsWith("UPDATE") && text.includes("resolved")) {
      const row = saved.find((item) => item.id === params[0] && item.follow_state === "open");
      if (!row) return [] as T[];
      row.follow_state = "resolved";
      return [row] as T[];
    }
    return [] as T[];
  };

  const good = await saveFeedback(
    { id: "a", jobId: "job-good-00000000000000000001", business: "emoro", stars: 5, comment: "Quick and tidy.", address: testFeedbackJob.address, tokenHash: "hash-a" },
    query,
    testBranchId,
  );
  assert.equal(good.ok, true);
  if (!good.ok) return;
  assert.equal(good.row.quoteState, "unquoted");
  assert.equal(good.row.followState, "none");
  assert.equal(feedbackMatches(good.row, "good"), true);
  const quoted = await markFeedbackQuoted(good.row.id, query, testBranchId);
  assert.equal(quoted?.quoteState, "quoted");
  assert.equal(feedbackMatches(quoted!, "quoted"), true);
  assert.equal(feedbackMatches(quoted!, "unquoted"), false);

  const low = await saveFeedback(
    { id: "b", jobId: "job-low-000000000000000000002", business: "emoro", stars: 2, comment: "Still leaking", address: testFeedbackJob.address, tokenHash: "hash-b" },
    query,
    testBranchId,
  );
  assert.equal(low.ok, true);
  if (!low.ok) return;
  assert.equal(low.row.quoteState, "none");
  assert.equal(low.row.followState, "open");
  assert.equal(feedbackMatches(low.row, "follow-up"), true);
  const resolved = await markFeedbackResolved(low.row.id, query, testBranchId);
  assert.equal(resolved?.followState, "resolved");

  const mid = await saveFeedback(
    { id: "m", jobId: "job-mid-000000000000000000003", business: "emoro", stars: 3, comment: "It was fine.", address: testFeedbackJob.address, tokenHash: "hash-m" },
    query,
    testBranchId,
  );
  assert.equal(mid.ok, true);
  if (!mid.ok) return;
  assert.equal(mid.row.quoteState, "none");
  assert.equal(mid.row.followState, "none");
  assert.equal(feedbackMatches(mid.row, "mid"), true);
  assert.equal(feedbackMatches(mid.row, "follow-up"), false);
  assert.equal(feedbackMatches(mid.row, "unquoted"), false);
  assert.equal(await markFeedbackQuoted(mid.row.id, query, testBranchId), null);

  const refused = await saveFeedback(
    { id: "c", jobId: testFeedbackJob.id, business: "emoro", stars: 5, comment: "", address: "", tokenHash: "hash-c" },
    query,
    productionBranchId,
  );
  assert.equal(refused.ok, false);
  const again = await saveFeedback(
    { id: "d", jobId: "job-good-00000000000000000001", business: "emoro", stars: 5, comment: "later", address: testFeedbackJob.address, tokenHash: "hash-a" },
    query,
    testBranchId,
  );
  assert.equal(again.ok && again.already, true);
  if (again.ok) assert.equal(again.row.comment, "Quick and tidy.");

  const lowScore = await saveFeedback(
    { id: "s6", jobId: "job-score6-00000000000000006", business: "emoro", score: 6, comment: "Not great", address: testFeedbackJob.address, tokenHash: "hash-s6" },
    query,
    testBranchId,
  );
  assert.equal(lowScore.ok && lowScore.row.followState, "none");
  assert.equal(lowScore.ok && lowScore.row.score, 6);
  assert.equal(lowScore.ok && feedbackMatches(lowScore.row, "mid"), true);
  assert.equal(lowScore.ok && feedbackMatches(lowScore.row, "follow-up"), false);
  const highScore = await saveFeedback(
    { id: "s10", jobId: "job-score10-0000000000000010", business: "emoro", score: 10, comment: "Excellent", address: testFeedbackJob.address, tokenHash: "hash-s10" },
    query,
    testBranchId,
  );
  assert.equal(highScore.ok && highScore.row.quoteState, "unquoted");
  assert.equal(highScore.ok && feedbackMatches(highScore.row, "good"), true);
  const averages = feedbackAverages([
    { stars: 5, score: null },
    { stars: 6, score: 6 },
    { stars: 10, score: 10 },
  ]);
  assert.equal(averages.starCount, 1);
  assert.equal(averages.starMean, 5);
  assert.equal(averages.scoreCount, 2);
  assert.equal(averages.scoreMean, 8);
  const zero = await saveFeedback(
    { id: "s0", jobId: "job-score0-00000000000000000", business: "emoro", score: 0, comment: "", address: testFeedbackJob.address, tokenHash: "hash-s0" },
    query,
    testBranchId,
  );
  assert.equal(zero.ok && zero.row.followState, "open");
  const rejected = await saveFeedback(
    { id: "s11", jobId: testFeedbackJob.id, business: "emoro", score: 11, comment: "", address: "", tokenHash: "hash-s11" },
    query,
    testBranchId,
  );
  assert.equal(rejected.ok, false);
});

test("a low score plans one company reply and a flag, without changing the invoice status", async () => {
  const letter = followUpLetter({ firstName: "Lumi", business: "emoro", address: testFeedbackJob.address });
  assert.match(letter, /^Hi Lumi,/);
  assert.match(letter, /recent work at TEST 1 Test Street, Testville/);
  assert.match(letter, /didn't fully meet your expectations/);
  assert.match(letter, /what didn't go well/);
  assert.match(letter, /Just reply to this email whenever it suits you\./);
  assert.match(letter, /Kind regards,\nEmoro Building$/);
  assert.equal(letter.includes("Pat"), false);
  assert.equal(replySubject("Repair Request At 1 Test St – Emoro Building"), "Re: Repair Request At 1 Test St – Emoro Building");
  assert.equal(replySubject("Re: already"), "Re: already");
  assert.equal(quietHours(new Date("2026-12-01T10:00:00.000Z")).queued, true);
  assert.equal(quietHours(new Date("2026-12-01T20:59:00.000Z")).queued, true);
  assert.equal(quietHours(new Date("2026-12-01T09:59:00.000Z")).queued, false);
  assert.equal(quietHours(new Date("2026-12-01T21:00:00.000Z")).queued, false);
  const flagged = applyFollowFlags([{ id: testFeedbackJob.id, scan: "overdue" as const }], [testFeedbackJob.id]);
  assert.equal(flagged[0]?.needsFollowUp, true);
  assert.equal(flagged[0]?.scan, "overdue");

  const row = { status: "Sent (Final Tax Invoice)", follow_email_state: null as string | null, flagged: false };
  const writes: string[] = [];
  const query: Query = async <T,>(text: string, params: unknown[] = []): Promise<T[]> => {
    writes.push(text);
    if (text.startsWith("ALTER") || text.startsWith("INSERT")) return [] as T[];
    if (text.startsWith("SELECT")) return [row] as T[];
    if (text.includes("needs_follow_up = true")) {
      if (!row.follow_email_state) row.follow_email_state = String(params[1]);
      row.flagged = true;
      return [] as T[];
    }
    if (text.includes("needs_follow_up = false")) {
      row.flagged = false;
      return [] as T[];
    }
    return [] as T[];
  };
  const first = await planFollowUp({ jobId: testFeedbackJob.id, business: "emoro", address: testFeedbackJob.address, queued: true }, query, testBranchId);
  assert.equal(first.ok && first.plan, "queued");
  assert.equal(row.status, "Sent (Final Tax Invoice)");
  assert.equal(row.flagged, true);
  assert.equal(writes.some((sql) => /SET\s+status\s*=/i.test(sql)), false);
  const second = await planFollowUp({ jobId: testFeedbackJob.id, business: "emoro", address: testFeedbackJob.address, queued: false }, query, testBranchId);
  assert.equal(second.ok && second.plan, "already");
  const restored = await restoreFollowUp(testFeedbackJob.id, query, testBranchId);
  assert.equal(restored.ok, true);
  assert.equal(row.flagged, false);
  assert.equal(row.status, "Sent (Final Tax Invoice)");
  const refused = await planFollowUp({ jobId: "x", business: "emoro", address: "", queued: false }, query, productionBranchId);
  assert.equal(refused.ok, false);
});

test("Leave keeps the personal SMS and shows the company preview beside it", () => {
  const leave = readFileSync(new URL("../src/components/jobs/leave-screen.tsx", import.meta.url), "utf8");
  const preview = readFileSync(new URL("../src/components/platform/leave-feedback.tsx", import.meta.url), "utf8");
  const rate = readFileSync(new URL("../src/components/rate/form.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/app/jobs/api/leave/route.ts", import.meta.url), "utf8");
  assert.match(leave, /verbatim=\{result\.outcome === "complete"\}/);
  assert.match(leave, /<SmsPicker/);
  assert.match(leave, /hidePersonalSms \? null/);
  assert.match(leave, /<LeaveFeedbackPreview/);
  assert.match(preview, /不会发送/);
  assert.equal(preview.includes("不再另发"), false);
  assert.equal(preview.includes("href=\"sms:"), false);
  assert.match(route, /PLATFORM_AUTOMATION_LIVE === "1"/);
  assert.equal(route.includes("PLATFORM_AUTOMATION_LIVE="), false);
  assert.match(rate, /How did we go\?/);
  assert.match(rate, /Anything else you'd like to tell us\? \(optional\)/);
  assert.match(rate, /Submit/);
  assert.match(rate, /Thanks\. We've got it\./);
  assert.match(rate, /Already submitted\. Thank you\./);
  assert.match(rate, /Logged-in staff cannot submit a tenant rating/);
  const api = readFileSync(new URL("../src/app/api/rate/route.ts", import.meta.url), "utf8");
  assert.match(api, /staffBlocksRating/);
  assert.match(api, /staffRateMessage/);
  assert.match(rate, /We may share your feedback with your property manager\./);
  assert.match(rate, /Poor/);
  assert.match(rate, /Excellent/);
  assert.equal(rate.includes("Not likely"), false);
  assert.equal(rate.includes("Very likely"), false);
  assert.match(rate, /const scores = \[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10\]/);
  assert.equal(rate.includes("★"), false);
  assert.equal(rate.includes("Google"), false);
  assert.equal(rate.includes("voucher"), false);
  assert.equal(rate.includes("within"), false);
});
