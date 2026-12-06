import assert from "node:assert/strict";
import test from "node:test";
import { draftEmailQuote, splitQuoteEmail } from "@/lib/jobs-app/draft-ai";
import { acceptQuote, quoteAcceptance, saveEmailQuote } from "@/lib/platform/billing/quote-store";
import {
  afterPhotoNotes,
  beforePhotoNotes,
  blindQuoteBrief,
  emailQuoteText,
  linesFromEmail,
  parseEmailQuoteJson,
  quoteInvoiceDiff,
  quotingStatus,
  shouldConfirmAcceptance,
  storedEmails,
  winRate,
  withoutInspectionCaveat,
} from "@/lib/platform/billing/quote-flow";
import { testBranchId } from "@/lib/platform/automations/types";
import type { PhotoFact } from "@/lib/jobs-app/photo-facts";
import type { Query } from "@/lib/jobs/queries";

const fact = (label: string, before: boolean, after: boolean): PhotoFact => ({ label, text: `${label} note. Before photo ${before ? "on file" : "not on file"}. After photo ${after ? "on file" : "not on file"}.`, before, after });

test("a before photo opens a quote from those notes, and quoting is the prominent status", () => {
  const notes = beforePhotoNotes([fact("Kitchen", true, false), fact("Roof", false, true)]);
  assert.match(notes, /Kitchen/);
  assert.equal(notes.includes("Roof"), false);
  assert.match(afterPhotoNotes([fact("Roof", false, true)]), /Roof/);
  assert.equal(quotingStatus("Quoting"), true);
  assert.equal(quotingStatus("Quoting (Scheduled)"), true);
  assert.equal(quotingStatus("In Progress"), false);
});

test("a quote can be drafted with no photos and does not add a site inspection line", () => {
  const brief = blindQuoteBrief({ description: "Replace the tap.", note: "Pat: mixer is loose", photoNotes: "", pmText: "From: pm@example.com\nPlease quote the tap." });
  assert.match(brief, /Replace the tap/);
  assert.match(brief, /mixer is loose/);
  assert.match(brief, /Please quote the tap/);
  assert.equal(/subject to (a )?site inspection/i.test(brief), false);
  const cleaned = withoutInspectionCaveat("We will replace the tap.\nSubject to a site inspection.\nTotal 120.00");
  assert.equal(/site inspection/i.test(cleaned), false);
  assert.match(cleaned, /We will replace the tap/);
});

test("an email quote is text to copy and is not sent", async () => {
  const previous = process.env.GEMINI_SMS_API_KEY;
  process.env.GEMINI_SMS_API_KEY = "test-key";
  const fetchImpl = (async () => Response.json({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ scope: "We will replace the tap.", lines: [{ label: "Tap", amount: "120.00" }, { label: "Subject to a site inspection", amount: "" }], amount: "120.00" }) }] } }],
  })) as typeof fetch;
  try {
    const draft = await draftEmailQuote({ kind: "rough", pricing: "one", brief: "Replace the tap." }, fetchImpl);
    assert.equal(draft.amount, "120.00");
    assert.match(draft.text, /We will replace the tap/);
    assert.equal(/site inspection/i.test(draft.text), false);
    assert.equal(draft.text.includes("sent"), false);
    const split = await splitQuoteEmail("Quote\nTap 120.00", fetchImpl);
    assert.equal(split.lines.some((line) => line.label === "Tap"), true);
  } finally {
    if (previous === undefined) delete process.env.GEMINI_SMS_API_KEY;
    else process.env.GEMINI_SMS_API_KEY = previous;
  }
});

test("a stored email can be split into lines for Pat to confirm", () => {
  const emails = storedEmails({
    description: "Replace the tap",
    sent: [{ id: "m1", subject: "Quote", body: "From: pm@example.com\nTap $120.00\nLabour $80.00" }],
  });
  assert.equal(emails.length, 1);
  assert.equal(emails[0]?.id, "m1");
  const lines = linesFromEmail(emails[0]?.body ?? "");
  assert.deepEqual(lines, [{ label: "Tap", amount: "120.00" }, { label: "Labour", amount: "80.00" }]);
  const parsed = parseEmailQuoteJson('{"scope":"Tap","lines":[{"label":"Tap","amount":"120"}],"amount":"120"}');
  assert.equal(parsed?.amount, "120.00");
});

test("acceptance is stored once and the win rate counts it", async () => {
  const docs: { id: string; sections: string }[] = [];
  const events: { docId: string; action: string }[] = [];
  let calls = 0;
  const query = (async (text: string, params: unknown[] = []) => {
    if (!text.includes("to_regclass") && !text.includes("INSERT INTO platform.billing_docs") && !text.includes("billing_events") && !text.includes("billing_docs")) calls += 1;
    if (text.includes("to_regclass")) return [{ exists: true }] as never[];
    if (text.includes("INSERT INTO platform.billing_docs")) {
      const id = `doc-${docs.length + 1}`;
      docs.push({ id, sections: String(params[9]) });
      return [{ id }] as never[];
    }
    if (text.includes("FROM platform.billing_docs") && text.includes("kind = 'quote'")) {
      return docs.map((doc) => ({ id: doc.id, sections: JSON.parse(doc.sections), accepted: events.some((event) => event.docId === doc.id && event.action === "accepted") })) as never[];
    }
    if (text.includes("action = 'accepted' LIMIT 1")) {
      const id = String(params[0]);
      return events.filter((event) => event.docId === id && event.action === "accepted").map((event) => ({ id: event.docId })) as never[];
    }
    if (text.includes("INSERT INTO platform.billing_events")) {
      events.push({ docId: String(params[0]), action: "accepted" });
      return [] as never[];
    }
    if (text.includes("SELECT id::text AS id FROM platform.billing_docs")) return docs.map((doc) => ({ id: doc.id })) as never[];
    return [] as never[];
  }) as Query;
  const env = { PLATFORM_BILLING_SHADOW: "1" };
  const job = { address: "TEST 1 Test Street" };
  const skipped = await saveEmailQuote({ env: {}, job, business: "emoro", jobId: "job-1", quote: { scope: "Tap", lines: [], amount: "10.00", text: "Tap" }, query, branchId: testBranchId });
  assert.equal(skipped.saved, false);
  assert.equal(docs.length, 0);
  const saved = await saveEmailQuote({ env, job, business: "emoro", jobId: "job-1", quote: { scope: "We will replace the tap.", lines: [{ label: "Tap", amount: "120.00" }], amount: "120.00", text: "We will replace the tap.\nTap — 120.00" }, query, branchId: testBranchId });
  assert.equal(saved.saved, true);
  assert.match(docs[0]?.sections ?? "", /"source":"email"/);
  const open = await quoteAcceptance(query, "job-1");
  assert.equal(open.quoteCount, 1);
  assert.equal(open.accepted, false);
  assert.equal(shouldConfirmAcceptance({ nextStatus: "In Progress", quoteCount: open.quoteCount, accepted: open.accepted }), true);
  const accepted = await acceptQuote({ env, job, jobId: "job-1", query, branchId: testBranchId });
  const again = await acceptQuote({ env, job, jobId: "job-1", query, branchId: testBranchId });
  assert.equal(accepted.accepted, true);
  assert.equal(again.reason, "already accepted");
  assert.equal(events.length, 1);
  const closed = await quoteAcceptance(query, "job-1");
  assert.equal(closed.accepted, true);
  assert.equal(shouldConfirmAcceptance({ nextStatus: "In Progress", quoteCount: closed.quoteCount, accepted: closed.accepted }), false);
  assert.deepEqual(winRate({ quotes: 2, accepted: 1 }), { quotes: 2, accepted: 1, rate: "50%" });
  assert.equal(calls >= 0, true);
});

test("an invoice draft can show what differs from the accepted quote", () => {
  const diff = quoteInvoiceDiff(
    [{ label: "Tap", amount: "120.00" }, { label: "Labour", amount: "80.00" }],
    "Tap 120.00\nCall out",
  );
  assert.deepEqual(diff, [{ label: "Labour", quote: "80.00", invoice: "missing" }]);
  const same = quoteInvoiceDiff([{ label: "Tap", amount: "120.00" }], "Tap 120.00");
  assert.deepEqual(same, []);
  assert.equal(emailQuoteText({ scope: "Subject to a site inspection", lines: [{ label: "Tap", amount: "10.00" }], amount: "10.00" }).includes("site inspection"), false);
});
