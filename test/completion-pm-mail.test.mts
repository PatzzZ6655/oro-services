import assert from "node:assert/strict";
import test from "node:test";

import { completionCatchUpNote, completionHtml, completionPlain, signedCompletionHtml } from "@/lib/platform/completion/plan";
import { queueCompletionEmail, type CompletionMail } from "@/lib/platform/completion/run";
import { emailSignatureHtml } from "@/lib/email-signature";
import { pmReviewBand, pmReviewLetter, tenantThanksLetter } from "@/lib/platform/pm-review/plan";
import { placePmReview, type PmReviewMail } from "@/lib/platform/pm-review/run";
import { emailBodyHtml } from "@/lib/email-signature";
import type { Query } from "@/lib/jobs/queries";

const morning = new Date("2026-12-06T23:00:00.000Z");

function memoryQuery(seed: { status?: string } = {}): { query: Query; marked: string[] } {
  const rows = new Map<string, { status: string; html: string; to: string }>();
  const marked: string[] = [];
  if (seed.status) rows.set("job-real", { status: seed.status, html: "Hi", to: "ada@example.com" });
  const query = (async (text: string, params: unknown[] = []) => {
    if (text.startsWith("INSERT")) {
      rows.set(String(params[0]), { status: "queued", html: String(params[3]), to: String(params[5] ?? "") });
      return [];
    }
    if (text.includes("SET status = 'sending'")) {
      const row = rows.get(String(params[0]));
      if (!row || row.status !== "queued") return [];
      row.status = "sending";
      return [{ job_id: params[0], business: "emoro", status: "sending", subject: "Re", html: row.html, message_id: "", to_address: row.to }];
    }
    if (text.includes("SET status = 'failed'")) {
      const row = rows.get(String(params[0]));
      if (row) row.status = "failed";
      marked.push("failed");
      return [];
    }
    if (text.includes("SET status = 'sent'")) return [];
    if (text.startsWith("SELECT")) {
      const row = rows.get(String(params[0]));
      return row ? [{ job_id: params[0], status: row.status, html: row.html }] : [];
    }
    return [];
  }) as Query;
  return { query, marked };
}

test("completion and property-manager letters keep their words and add the logo signature", () => {
  for (const business of ["emoro", "emporo"] as const) {
    const html = completionHtml({ business, address: "1 Native St & Lane", names: ["Ada Tenant"] });
    const text = completionPlain(html);
    const signed = signedCompletionHtml(text, business);
    assert.match(text, /The works at 1 Native St & Lane are now complete/);
    assert.equal(text.includes("googleusercontent"), false);
    assert.match(signed, /ci3\.googleusercontent\.com\/mail-sig\//);
    assert.equal(signed.includes("orosvc.com/email/"), false);
    assert.match(signed, new RegExp(business === "emporo" ? "Emporo Plumbing Pty Ltd" : "Emoro Building Pty Ltd"));
    assert.match(signed, /The works at 1 Native St &amp; Lane are now complete/);
    const letter = pmReviewLetter({ address: "1 Native St", score: 9, comment: "Lovely", link: "https://www.orosvc.com/review/token", business });
    const wrapped = emailBodyHtml(letter.text, business);
    assert.match(letter.text, /rated our recent work 9\/10/);
    assert.match(wrapped, /ci3\.googleusercontent\.com\/mail-sig\//);
    assert.equal(wrapped.includes("orosvc.com/email/"), false);
    assert.match(emailSignatureHtml(business), /ci3\.googleusercontent\.com\/mail-sig\//);
    const thanks = tenantThanksLetter({ name: "Ada", address: "1 Native St", comment: "", business });
    assert.match(emailBodyHtml(thanks.text, business), /Thank you for taking the time/);
  }
});

test("a real completion email is skipped when Notion or the native queue already has it, and a failed send clears the tick", async () => {
  const logs: string[] = [];
  const original = console.info;
  console.info = (message?: unknown) => {
    logs.push(String(message));
  };
  try {
    const ticked = memoryQuery();
    const skipped = await queueCompletionEmail({
      phones: ["0411111111"],
      env: { PLATFORM_NATIVE_COMPLETION_EMAIL: "1", PLATFORM_REAL_COMPLETION_EMAIL: "1" },
      now: morning,
      query: ticked.query,
      alreadyEmailed: async () => "yes",
      mail: async () => {
        throw new Error("must not send");
      },
      letter: { jobId: "job-real", business: "emoro", address: "1 Hopetoun St", names: ["Ada"], vacant: false, replyTo: "", emails: ["ada@example.com"] },
    });
    assert.equal(skipped.status, "skipped");
    assert.match(logs.join("\n"), /already ticked/);

    const queued = memoryQuery({ status: "queued" });
    const again = await queueCompletionEmail({
      phones: ["0411111111"],
      env: { PLATFORM_NATIVE_COMPLETION_EMAIL: "1", PLATFORM_REAL_COMPLETION_EMAIL: "1" },
      now: morning,
      query: queued.query,
      alreadyEmailed: async () => "no",
      mail: async () => ({ sent: true, messageId: "<x>" }),
      letter: { jobId: "job-real", business: "emoro", address: "1 Hopetoun St", names: ["Ada"], vacant: false, replyTo: "", emails: ["ada@example.com"] },
    });
    assert.equal(again.status, "skipped");
    assert.match(logs.join("\n"), /already queued/);

    let cleared = 0;
    const sent: CompletionMail[] = [];
    const fresh = memoryQuery();
    const failed = await queueCompletionEmail({
      phones: ["0411111111"],
      env: { PLATFORM_NATIVE_COMPLETION_EMAIL: "1", PLATFORM_REAL_COMPLETION_EMAIL: "1" },
      now: morning,
      query: fresh.query,
      alreadyEmailed: async () => "no",
      markEmailed: async () => true,
      clearEmailed: async () => {
        cleared += 1;
        return true;
      },
      mail: async (message) => {
        sent.push(message);
        return { sent: false, messageId: "" };
      },
      letter: { jobId: "job-new", business: "emporo", address: "2 Pipe St", names: ["Lee"], vacant: false, replyTo: "", emails: ["lee@example.com"] },
    });
    assert.equal(failed.status, "queued");
    assert.equal(cleared, 1);
    assert.match(sent[0]?.html ?? "", /Emporo Plumbing Pty Ltd/);
    assert.match(sent[0]?.text ?? "", /The works at 2 Pipe St are now complete/);
    assert.equal(sent[0]?.html.includes("orosvc.com/email/"), false);
    assert.match(logs.join("\n"), /was cleared/);
  } finally {
    console.info = original;
  }
  const note = completionCatchUpNote([
    { jobId: "old", completedAt: "2026-11-01T00:00:00.000Z", emailed: false, threadId: "<a@b>" },
    { jobId: "done", completedAt: "2026-12-08T00:00:00.000Z", emailed: true, threadId: "<a@b>" },
    { jobId: "waiting", completedAt: "2026-12-08T00:00:00.000Z", emailed: false, threadId: "<a@b>" },
  ], new Date("2026-12-09T00:00:00.000Z"));
  assert.match(note, /waiting/);
  assert.equal(note.includes("old"), false);
  assert.match(note, /Nothing was sent/);
});

test("a low score alerts Pat on a real job even when the property-manager email switch is off", async () => {
  const alerts: { text: string }[] = [];
  const mailed: PmReviewMail[] = [];
  const rows = new Map<string, Record<string, unknown>>();
  const query = (async (text: string, params: unknown[] = []) => {
    if (text.includes("CREATE") || text.startsWith("ALTER")) return [];
    if (text.startsWith("INSERT") && text.includes("'low'")) {
      rows.set(String(params[0]), { job_id: params[0], status: "pending", kind: "low" });
      return [{ job_id: params[0] }];
    }
    if (text.includes("SET status = 'alerted'")) return [];
    if (text.startsWith("SELECT")) return [];
    return [];
  }) as Query;
  const env = { PLATFORM_NATIVE_PM_REVIEW_EMAIL: "1" };
  const low = await placePmReview({
    jobId: "42f91037f9ca8100a6aad3485b787543",
    business: "emoro",
    address: "1 Hopetoun St",
    score: 4,
    comment: "Still leaking",
    phones: ["0411111111"],
    vacant: false,
    pmEmail: "zhuyubskl@hotmail.com",
    tenantName: "Ada",
    tenantEmail: "ada@example.com",
    tenantReply: "",
    scheduleReply: "",
    env,
    now: morning,
    query,
    mail: async (message) => {
      mailed.push(message);
      return { sent: true, messageId: "<no>" };
    },
    alert: async (message) => {
      alerts.push(message);
      return true;
    },
  });
  assert.equal(pmReviewBand(4), "none");
  assert.equal(low.status, "alerted");
  assert.equal(alerts.length, 1);
  assert.equal(mailed.length, 0);
  const letter = await placePmReview({
    jobId: "42f91037f9ca8100a6aad3485b787544",
    business: "emoro",
    address: "1 Hopetoun St",
    score: 9,
    comment: "Good",
    phones: ["0411111111"],
    vacant: false,
    pmEmail: "zhuyubskl@hotmail.com",
    tenantName: "Ada",
    tenantEmail: "ada@example.com",
    tenantReply: "",
    scheduleReply: "",
    env,
    now: morning,
    query,
    mail: async (message) => {
      mailed.push(message);
      return { sent: true, messageId: "<no>" };
    },
    alert: async () => {
      throw new Error("must not alert");
    },
  });
  assert.equal(letter.status, "refused");
  assert.equal(mailed.length, 0);
});
