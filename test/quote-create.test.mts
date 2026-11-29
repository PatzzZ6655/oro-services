import assert from "node:assert/strict";
import test from "node:test";
import { fillQuotePlaceholders } from "@/lib/jobs-app/quote-doc";
import {
  chooseQuotePage,
  docTextHasQuotePlaceholders,
  googleDocPlainText,
  isIssuedQuoteId,
  melbourneDate,
  nextQuoteId,
  planQuoteCreate,
  quoteCreateEnabled,
  quoteDocPollDelaysMs,
  quoteIdPrefix,
  quoteIssueDate,
  quotePropertyKey,
  quoteValidUntil,
  quoteWordingError,
  redactGoogleBody,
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

test("a draft doc with placeholders is filled in place, and a filled doc is left alone", () => {
  const open = { pageId: "draft", quoteId: "EMB_Q_0063", docId: "doc-open", issueDate: "2026-11-25", status: "Draft" };
  const filled = { pageId: "sent", quoteId: "EMB_Q_0062", docId: "doc-filled", issueDate: "2026-11-25", status: "Draft Sent" };
  const bare = { pageId: "bare", quoteId: "EMB_Q_0064", docId: "", issueDate: "2026-11-20", status: "Draft" };
  assert.equal(planQuoteCreate([open], true).action, "fill");
  assert.equal(planQuoteCreate([open], false).action, "exists");
  assert.equal(planQuoteCreate([filled], true).action, "exists");
  assert.equal(planQuoteCreate([bare], false).action, "reuse");
  assert.equal(planQuoteCreate([], false).action, "create");
  const text = googleDocPlainText({ body: { content: [{ paragraph: { elements: [{ textRun: { content: "Hello {{service_overview}}." } }] } }] } });
  assert.equal(docTextHasQuotePlaceholders(text), true);
  assert.equal(docTextHasQuotePlaceholders("We will supply and install the tap."), false);
});

test("a Google wording failure keeps the status and drops tokens", async () => {
  const body = JSON.stringify({ error: { status: "PERMISSION_DENIED", message: "token ya29.SECRETTOKEN" } });
  assert.equal(quoteWordingError(403, body), "The quote wording could not be written. Google returned 403 PERMISSION_DENIED.");
  assert.equal(redactGoogleBody(body).includes("ya29.SECRETTOKEN"), false);
  const logs: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args.map((item) => String(item)).join(" "));
  };
  const previous = {
    id: process.env.GOOGLE_CLIENT_ID,
    secret: process.env.GOOGLE_CLIENT_SECRET,
    refresh: process.env.GOOGLE_DRIVE_REFRESH_TOKEN,
  };
  process.env.GOOGLE_CLIENT_ID = "client";
  process.env.GOOGLE_CLIENT_SECRET = "client-secret";
  process.env.GOOGLE_DRIVE_REFRESH_TOKEN = "refresh-secret";
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com")) return new Response(JSON.stringify({ access_token: "ya29.SECRETTOKEN" }), { status: 200 });
    if (url.includes(":batchUpdate")) return new Response(body, { status: 403 });
    return new Response(JSON.stringify({ body: { content: [] } }), { status: 200 });
  };
  try {
    await assert.rejects(
      () => fillQuotePlaceholders("doc-1", { serviceOverview: "We will supply and install the tap.", workItems: [], materials: "", notes: [] }, fetchImpl),
      /403 PERMISSION_DENIED/,
    );
    const logged = logs.join("\n");
    assert.match(logged, /quote google token refresh 200/);
    assert.match(logged, /quote docs batchUpdate 403/);
    assert.equal(logged.includes("ya29.SECRETTOKEN"), false);
    assert.equal(logged.includes("refresh-secret"), false);
    assert.equal(logged.includes("client-secret"), false);
  } finally {
    console.error = original;
    if (previous.id === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = previous.id;
    if (previous.secret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = previous.secret;
    if (previous.refresh === undefined) delete process.env.GOOGLE_DRIVE_REFRESH_TOKEN;
    else process.env.GOOGLE_DRIVE_REFRESH_TOKEN = previous.refresh;
  }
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
