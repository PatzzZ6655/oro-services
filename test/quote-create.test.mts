import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseQuotePage,
  isIssuedQuoteId,
  melbourneDate,
  nextQuoteId,
  quoteCreateEnabled,
  quoteDocPollDelaysMs,
  quoteIdPrefix,
  quoteIssueDate,
  quotePropertyKey,
  quoteValidUntil,
  waitForQuoteDocId,
  jobPropertyKey,
} from "@/lib/jobs-app/quote-doc";

test("quote numbers follow EMB_Q and EMP_Q, and valid until is 14 days after the Melbourne issue date", () => {
  assert.equal(nextQuoteId(["EMB_Q_0062", "EMB_QW_0004", "Jane_34 Darwin Rd"], "emoro"), "EMB_Q_0063");
  assert.equal(nextQuoteId(["EMP_Q_0053"], "emporo"), "EMP_Q_0054");
  assert.equal(nextQuoteId([], "emporo"), "EMP_Q_0001");
  assert.equal(isIssuedQuoteId("EMB_Q_0062", "emoro"), true);
  assert.equal(isIssuedQuoteId("EMB_QW_0004", "emoro"), false);
  assert.equal(isIssuedQuoteId("Kitchen leak", "emoro"), false);
  assert.equal(quoteIdPrefix("emoro"), "EMB_Q_");
  assert.equal(quoteValidUntil("2026-11-25"), "2026-12-09");
  assert.equal(quoteValidUntil("2026-12-25"), "2027-01-08");
  assert.equal(melbourneDate(new Date("2026-11-28T14:00:00Z")), "2026-11-29");
  assert.equal(melbourneDate(new Date("2026-11-28T12:00:00Z")), "2026-11-28");
  assert.equal(quoteIssueDate("2026-11-25T00:00:00.000Z", new Date("2026-11-29T00:00:00Z")), "2026-11-25");
  assert.equal(quoteIssueDate("", new Date("2026-11-28T14:00:00Z")), "2026-11-29");
});

test("a draft quote page is reused, and a page that already has a document is left alone", () => {
  const draft = { pageId: "draft", quoteId: "Job title", docId: "", issueDate: "", status: "Draft" };
  const done = { pageId: "done", quoteId: "EMB_Q_0062", docId: "doc-1", issueDate: "2026-11-25", status: "Draft Sent" };
  assert.equal(chooseQuotePage([draft]).action, "reuse");
  assert.equal(chooseQuotePage([done, draft]).action, "exists");
  assert.equal(chooseQuotePage([]).action, "create");
  assert.equal(quotePropertyKey("emoro"), "Property ");
  assert.equal(quotePropertyKey("emporo"), "Property");
  assert.equal(jobPropertyKey("emporo"), "Properties (Plumbing)");
});

test("Create stays off unless QUOTE_CREATE_ENABLED is exactly 1, and the doc poll waits about 60 seconds", () => {
  assert.equal(quoteCreateEnabled("1"), true);
  assert.equal(quoteCreateEnabled("true"), false);
  assert.equal(quoteCreateEnabled(undefined), false);
  assert.equal(quoteDocPollDelaysMs.reduce((sum, delay) => sum + delay, 0), 60_000);
});

test("the doc id poll backs off and stops when Notion has the id", async () => {
  const reads: string[] = [];
  const waits: number[] = [];
  const previous = process.env.NOTION_TOKEN;
  process.env.NOTION_TOKEN = "token";
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    reads.push(url);
    const docId = reads.length >= 3 ? "doc-9" : "";
    return new Response(JSON.stringify({ properties: { "Google Doc ID": { rich_text: docId ? [{ plain_text: docId }] : [] } } }), { status: 200 });
  };
  try {
    const docId = await waitForQuoteDocId("page-1", fetchImpl, async (ms) => {
      waits.push(ms);
    });
    assert.equal(docId, "doc-9");
    assert.deepEqual(waits, [1_000, 2_000]);
  } finally {
    if (previous === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previous;
  }
});
