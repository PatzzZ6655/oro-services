import assert from "node:assert/strict";
import test from "node:test";

import {
  jobPageFacts,
  quoteDecisionEnabled,
  quoteDecisionFolder,
  quoteDecisionMark,
  quoteDecisionProperties,
  quoteDecisionTestJob,
  quotePageFacts,
  quoteParentMove,
  runQuoteDecision,
  sameNotionPage,
} from "@/lib/platform/drive/quote-decision";

const jobId = "42f91037-f9ca-8100-a6aa-d3485b787543";
const quoteId = "42f91037-f9ca-8111-b6aa-d3485b787543";
const pdfId = "1pdfQuoteFileId0000000000001";
const recent = "12zY7D4gfCerHOrEMzmdSSHBbEQz43eHt";

test("the accepted or rejected mark follows the quote status", () => {
  assert.equal(quoteDecisionMark(""), "");
  assert.equal(quoteDecisionMark("Quote Pending Approve"), "");
  assert.equal(quoteDecisionMark("Quote Approved_Webhook"), "approve");
  assert.equal(quoteDecisionMark("Quote Rejected_Webhook"), "reject");
});

test("quote approve stays off unless the flag is exactly 1", () => {
  assert.equal(quoteDecisionEnabled({}), false);
  assert.equal(quoteDecisionEnabled({ PLATFORM_NATIVE_QUOTE_DECISION: "true" }), false);
  assert.equal(quoteDecisionEnabled({ PLATFORM_NATIVE_QUOTE_DECISION: "1" }), true);
});

test("only a test job can be filed here", () => {
  assert.equal(quoteDecisionTestJob({ title: "Test_ 99 Native Test St", address: "12 Smith St", phones: [] }), true);
  assert.equal(quoteDecisionTestJob({ title: "Washer", address: "12 Smith St", phones: ["0430016655"] }), true);
  assert.equal(quoteDecisionTestJob({ title: "Washer", address: "12 Smith St", phones: ["0412345678"] }), false);
});

test("approve and reject write the Make statuses and no date", () => {
  const approved = quoteDecisionProperties("approve");
  const rejected = quoteDecisionProperties("reject");
  assert.equal(JSON.stringify(approved).includes("date"), false);
  assert.equal(JSON.stringify(rejected).includes("date"), false);
  assert.deepEqual(approved.quote.Status, { select: { name: "Quote Approved_Webhook" } });
  assert.deepEqual(approved.quote["Quote File Moved"], { checkbox: true });
  assert.deepEqual(approved.job, { Status: { select: { name: "Quote (Approved)" } } });
  assert.deepEqual(rejected.quote, { Status: { select: { name: "Quote Rejected_Webhook" } } });
  assert.equal(rejected.job, null);
  assert.equal(quoteDecisionFolder("emoro", "approve"), "1BEmvVMrMta_SREMdORLdk2WokYY7wdyh");
  assert.equal(quoteDecisionFolder("emoro", "reject"), "12DqBdozxyCGFPMlVavc3y0-9yv0erZH7");
  assert.equal(quoteDecisionFolder("emporo", "approve"), "1cRxABwAHmh4Uoab8L-sXw3O_NjcGw0m3");
  assert.equal(quoteDecisionFolder("emporo", "reject"), "179QBYbUgscW4iKNlZ99n1goUO98mnEIN");
});

test("a PDF already in the destination is not moved again", () => {
  assert.deepEqual(quoteParentMove([recent], quoteDecisionFolder("emoro", "approve")), {
    add: quoteDecisionFolder("emoro", "approve"),
    remove: recent,
  });
  assert.deepEqual(quoteParentMove([quoteDecisionFolder("emoro", "reject")], quoteDecisionFolder("emoro", "reject")), { already: true });
  assert.equal("blocked" in quoteParentMove([], quoteDecisionFolder("emoro", "approve")), true);
});

test("quote facts come from the PDF id, the tick, and the linked job", () => {
  const facts = quotePageFacts({
    "PDF ID": { rich_text: [{ plain_text: pdfId }] },
    "Quote File Moved": { checkbox: false },
    Job: { relation: [{ id: jobId }] },
  });
  assert.equal(facts.pdfId, pdfId);
  assert.equal(facts.fileMoved, false);
  assert.equal(sameNotionPage(facts.jobPageId, jobId.replace(/-/g, "")), true);
  const job = jobPageFacts("emoro", {
    Job: { title: [{ plain_text: "Test_ 99 Native Test St" }] },
    "Property Address (rollup)": { rollup: { array: [{ rich_text: [{ plain_text: "99 Native Test St" }] }] } },
    "Contact Phone": { rollup: { array: [{ phone_number: "0430016655" }] } },
  });
  assert.equal(quoteDecisionTestJob(job), true);
});

function page(properties: Record<string, unknown>): Response {
  return Response.json({ properties });
}

test("approve moves the PDF then writes the quote and the job", async () => {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const target = String(url);
    calls.push(`${init?.method ?? "GET"} ${target}`);
    if (target.includes("api.notion.com") && (init?.method ?? "GET") === "GET" && target.includes(quoteId)) {
      return page({
        "PDF ID": { rich_text: [{ plain_text: pdfId }] },
        "Quote File Moved": { checkbox: false },
        Job: { relation: [{ id: jobId }] },
      });
    }
    if (target.includes("api.notion.com") && (init?.method ?? "GET") === "GET") {
      return page({
        Job: { title: [{ plain_text: "Test_ 99 Native Test St" }] },
        "Property Address (rollup)": { rollup: { array: [{ rich_text: [{ plain_text: "99 Native Test St" }] }] } },
      });
    }
    if (target.includes("drive/v3/files") && (init?.method ?? "GET") === "GET") {
      return Response.json({ id: pdfId, name: "quote.pdf", mimeType: "application/pdf", parents: [recent], trashed: false });
    }
    if (target.includes("addParents=")) {
      assert.match(target, new RegExp(`addParents=${quoteDecisionFolder("emoro", "approve")}`));
      assert.match(target, new RegExp(`removeParents=${recent}`));
      assert.equal(target.includes("copy"), false);
      return Response.json({ id: pdfId, parents: [quoteDecisionFolder("emoro", "approve")] });
    }
    if (init?.method === "PATCH" && target.includes(quoteId)) {
      const body = JSON.parse(String(init.body)) as { properties: Record<string, unknown> };
      assert.equal(JSON.stringify(body).includes("date"), false);
      assert.equal((body.properties["Quote File Moved"] as { checkbox: boolean }).checkbox, true);
      return Response.json({ ok: true });
    }
    if (init?.method === "PATCH") {
      const body = JSON.parse(String(init.body)) as { properties: { Status: { select: { name: string } } } };
      assert.equal(body.properties.Status.select.name, "Quote (Approved)");
      return Response.json({ ok: true });
    }
    return new Response("missing", { status: 500 });
  }) as typeof fetch;
  const result = await runQuoteDecision({
    decision: "approve",
    business: "emoro",
    jobId,
    pageId: quoteId,
    fetchImpl,
    driveToken: "drive-token",
    notionToken: "notion-token",
  });
  assert.equal(result.ok, true);
  assert.equal(result.changed, true);
  assert.equal(result.status, "Quote Approved_Webhook");
  assert.match(result.message, /Emoro Approved/);
  assert.equal(calls.some((call) => call.startsWith("PATCH") && call.includes("addParents=")), true);
});

test("a ticked quote and a real job change nothing", async () => {
  const filed = await runQuoteDecision({
    decision: "approve",
    business: "emoro",
    jobId,
    pageId: quoteId,
    driveToken: "drive-token",
    notionToken: "notion-token",
    fetchImpl: (async (url: string) => {
      const target = String(url);
      if (target.includes(quoteId)) {
        return page({
          "PDF ID": { rich_text: [{ plain_text: pdfId }] },
          "Quote File Moved": { checkbox: true },
          Job: { relation: [{ id: jobId }] },
        });
      }
      return page({ Job: { title: [{ plain_text: "Test_ 99 Native Test St" }] } });
    }) as typeof fetch,
  });
  assert.equal(filed.ok, true);
  assert.equal(filed.changed, false);
  assert.match(filed.message, /Nothing was moved/);

  const real = await runQuoteDecision({
    decision: "reject",
    business: "emporo",
    jobId,
    pageId: quoteId,
    driveToken: "drive-token",
    notionToken: "notion-token",
    fetchImpl: (async (url: string) => {
      const target = String(url);
      if (target.includes(quoteId)) {
        return page({
          "PDF ID": { rich_text: [{ plain_text: pdfId }] },
          "Quote File Moved": { checkbox: false },
          Job: { relation: [{ id: jobId }] },
        });
      }
      return page({
        Job: { title: [{ plain_text: "Washer" }] },
        "Address Rollup": { rollup: { array: [{ rich_text: [{ plain_text: "12 Smith St" }] }] } },
        "Contact Phone": { rollup: { array: [{ phone_number: "0412345678" }] } },
      });
    }) as typeof fetch,
  });
  assert.equal(real.http, 403);
  assert.equal(real.changed, false);
  assert.match(real.message, /Nothing was moved/);
});

test("reject moves into Cancelled and does not change the job", async () => {
  const methods: string[] = [];
  const result = await runQuoteDecision({
    decision: "reject",
    business: "emporo",
    jobId,
    pageId: quoteId,
    driveToken: "drive-token",
    notionToken: "notion-token",
    fetchImpl: (async (url: string, init?: RequestInit) => {
      const target = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && target.includes("api.notion.com") && target.includes(quoteId)) {
        return page({
          "PDF ID": { rich_text: [{ plain_text: pdfId }] },
          "Quote File Moved": { checkbox: false },
          Job: { relation: [{ id: jobId }] },
        });
      }
      if (method === "GET" && target.includes("api.notion.com")) {
        return page({ Job: { title: [{ plain_text: "Test_ plumbing" }] } });
      }
      if (method === "GET") return Response.json({ id: pdfId, name: "quote.pdf", mimeType: "application/pdf", parents: [recent], trashed: false });
      if (target.includes("addParents=")) {
        assert.match(target, new RegExp(quoteDecisionFolder("emporo", "reject")));
        return Response.json({ id: pdfId });
      }
      methods.push(`${method} ${target.includes(quoteId) ? "quote" : "job"}`);
      const body = JSON.parse(String(init?.body)) as { properties: Record<string, unknown> };
      assert.equal("Quote File Moved" in body.properties, false);
      assert.equal(JSON.stringify(body).includes("date"), false);
      return Response.json({ ok: true });
    }) as typeof fetch,
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, "Quote Rejected_Webhook");
  assert.deepEqual(methods, ["PATCH quote"]);
  assert.match(result.message, /Emporo Cancelled/);
});
