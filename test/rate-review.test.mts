import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Query } from "@/lib/jobs/queries";
import { testBranchId } from "@/lib/platform/automations/types";
import { testFeedbackJob } from "@/lib/platform/feedback/copy";
import { loadFeedbackByJob, reviewOutcome, saveFeedback } from "@/lib/platform/feedback/store";
import { feedbackTokenTtlSeconds, readFeedbackToken, signFeedbackToken } from "@/lib/platform/feedback/token";
import { JOBS_COOKIE, jobsSessionCookieOptions, signJobsSession } from "@/lib/jobs-app/session";
import { staffRateMessage } from "@/lib/platform/feedback/rate-guard";
import { goodScoreAlert, pmReviewLetter } from "@/lib/platform/pm-review/plan";

const secret = "test-secret-value-16";

function memoryQuery(): { query: Query; rows: Record<string, unknown>[] } {
  const rows: Record<string, unknown>[] = [];
  const query: Query = async <T,>(text: string, params: unknown[] = []): Promise<T[]> => {
    if (text.startsWith("CREATE") || text.startsWith("ALTER")) return [] as T[];
    if (text.startsWith("INSERT")) {
      const jobKey = String(params[1] ?? "").replace(/-/g, "").toLowerCase();
      if (rows.some((row) => row.token_hash === params[8] || String(row.job_id).replace(/-/g, "").toLowerCase() === jobKey)) return [] as T[];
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
        received_at: "2026-12-19T01:00:00.000Z",
        follow_plan: "",
      };
      rows.push(row);
      return [row] as T[];
    }
    if (text.includes("replace(lower(job_id)")) {
      return rows.filter((row) => String(row.job_id).replace(/-/g, "").toLowerCase() === params[0]) as T[];
    }
    if (text.includes("token_hash =")) {
      return rows.filter((row) => row.token_hash === params[0] || String(row.job_id).replace(/-/g, "").toLowerCase() === params[1]) as T[];
    }
    return [] as T[];
  };
  return { query, rows };
}

test("rating tokens stay signed, expire after 90 days, and still accept older links", () => {
  const issued = Date.parse("2026-09-01T00:00:00.000Z");
  const token = signFeedbackToken(testFeedbackJob, secret, issued);
  assert.equal(readFeedbackToken(token, secret, issued)?.jobId, testFeedbackJob.id);
  assert.equal(readFeedbackToken(token, secret, issued + (feedbackTokenTtlSeconds - 10) * 1000)?.jobId, testFeedbackJob.id);
  assert.equal(readFeedbackToken(token, secret, issued + (feedbackTokenTtlSeconds + 10) * 1000), null);
  assert.equal(readFeedbackToken(`${token}x`, secret, issued), null);
  const legacyBody = Buffer.from(JSON.stringify({ j: testFeedbackJob.id, b: "emoro", a: testFeedbackJob.address }), "utf8").toString("base64url");
  const legacy = `${legacyBody}.${createHmac("sha256", secret).update(legacyBody).digest("base64url")}`;
  assert.equal(readFeedbackToken(legacy, secret)?.address, testFeedbackJob.address);
});

test("a job keeps the first score and comment when the same or another token is used again", async () => {
  const { query } = memoryQuery();
  const first = await saveFeedback(
    { id: "one", jobId: testFeedbackJob.id, business: "emoro", score: 9, comment: "Great job", address: testFeedbackJob.address, tokenHash: "token-one" },
    query,
    testBranchId,
  );
  assert.equal(first.ok && first.already, false);
  assert.equal(first.ok && first.row.score, 9);
  assert.equal(first.ok && first.row.comment, "Great job");
  assert.equal(first.ok && first.row.outcome, "good");
  const sameToken = await saveFeedback(
    { id: "two", jobId: testFeedbackJob.id, business: "emoro", score: 2, comment: "Changed", address: testFeedbackJob.address, tokenHash: "token-one" },
    query,
    testBranchId,
  );
  assert.equal(sameToken.ok && sameToken.already, true);
  assert.equal(sameToken.ok && sameToken.row.score, 9);
  assert.equal(sameToken.ok && sameToken.row.comment, "Great job");
  const otherToken = await saveFeedback(
    { id: "three", jobId: testFeedbackJob.id.replace(/-/g, ""), business: "emoro", score: 1, comment: "Overwrite", address: testFeedbackJob.address, tokenHash: "token-two" },
    query,
    testBranchId,
  );
  assert.equal(otherToken.ok && otherToken.already, true);
  assert.equal(otherToken.ok && otherToken.row.score, 9);
  const loaded = await loadFeedbackByJob(testFeedbackJob.id, query);
  assert.equal(loaded?.score, 9);
  assert.equal(reviewOutcome(4, 4), "bad");
  assert.equal(reviewOutcome(6, 6), "neutral");
  assert.equal(reviewOutcome(10, 10), "good");
});

test("staff session cookie is site-wide and the rate route rejects a logged-in staff submit", async () => {
  process.env.JOBS_SESSION_SECRET = "test-session-secret-value";
  process.env.JOBS_ALLOWED_EMAILS = "pat.z@orosvc.com";
  assert.equal(jobsSessionCookieOptions().path, "/");
  const session = await signJobsSession("pat.z@orosvc.com");
  const { staffBlocksRating } = await import("@/lib/platform/feedback/rate-guard");
  assert.equal(await staffBlocksRating(new Request("http://localhost:3000/api/rate", {
    method: "POST",
    headers: { cookie: `${JOBS_COOKIE}=${encodeURIComponent(session)}` },
  })), true);
  assert.equal(await staffBlocksRating(new Request("http://localhost:3000/api/rate", { method: "POST" })), false);
  const route = readFileSync(new URL("../src/app/api/rate/route.ts", import.meta.url), "utf8");
  assert.match(route, /staffBlocksRating/);
  assert.match(route, /status: 403/);
  assert.equal(staffRateMessage, "Logged-in staff cannot submit a tenant rating.");
  const page = readFileSync(new URL("../src/app/rate/[token]/page.tsx", import.meta.url), "utf8");
  const form = readFileSync(new URL("../src/components/rate/form.tsx", import.meta.url), "utf8");
  assert.match(page, /readJobsSession/);
  assert.match(page, /loadPublicFeedback/);
  assert.match(form, /Staff preview/);
  assert.match(form, /Already submitted\. Thank you\./);
  assert.equal(page.includes("/jobs/login"), false);
});

test("the property-manager letter and good-review FYI carry address, work, score, and comment", () => {
  const letter = pmReviewLetter({
    address: "12 Test Street, Richmond",
    score: 10,
    comment: "Very tidy.",
    work: "Repair the leaking laundry tap.",
    link: "https://www.orosvc.com/review/token",
    business: "emporo",
  });
  assert.match(letter.text, /12 Test Street, Richmond/);
  assert.match(letter.text, /10\/10/);
  assert.match(letter.text, /Work: Repair the leaking laundry tap\./);
  assert.match(letter.text, /Tenant's comment: "Very tidy\."/);
  const alert = goodScoreAlert({ address: "12 Test Street, Richmond", score: 10, comment: "Very tidy.", work: "Repair the leaking laundry tap." });
  assert.equal(alert.split("\n").length, 3);
  assert.match(alert, /⭐ <b>Good review<\/b>/);
  assert.match(alert, /12 Test Street, Richmond/);
  assert.match(alert, /10\/10/);
  assert.match(alert, /Very tidy/);
  const live = readFileSync(new URL("../src/lib/platform/feedback/live.ts", import.meta.url), "utf8");
  const telegram = readFileSync(new URL("../src/lib/platform/feedback/telegram-live.ts", import.meta.url), "utf8");
  assert.match(live, /sendGoodReviewAlert/);
  assert.match(live, /score >= 8/);
  assert.match(telegram, /disable_notification: true/);
  assert.match(telegram, /goodScoreAlert/);
});
