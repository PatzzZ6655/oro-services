import assert from "node:assert/strict";
import test from "node:test";

import { readFileSync } from "node:fs";
import { matchingUnsentDraft, notionDraftProperties, notionDraftStatus, notionInvoicingJobStatus, invoicePageForNumber } from "@/lib/platform/invoices/notion-draft";
import { writeNotionInvoiceSent } from "@/lib/platform/invoices/doc-source";
import { notionSentInvoiceProperties } from "@/lib/platform/invoices/sent-status";

test("a new invoice page is a Draft and does not use a ready-to-send status", () => {
  const general = notionDraftProperties({ number: "TEST_INV_S012", jobId: "job-1", type: "general", docId: "doc", amountEx: "" });
  assert.deepEqual(general.Status, { select: { name: notionDraftStatus } });
  assert.equal("Invoice Type" in general, false);
  assert.equal("Issue Date" in general, false);
  assert.equal("reminder send" in general, false);
  assert.equal(JSON.stringify(general).includes("Ready to send"), false);
  assert.equal(JSON.stringify(general).includes("Paid"), false);
  const deposit = notionDraftProperties({ number: "EMB_INV_0180", jobId: "job-1", type: "deposit", docId: "doc", amountEx: "150.50", customerId: "pm", propertyId: "property" });
  assert.deepEqual(deposit["Invoice Type"], { select: { name: "Deposit" } });
  assert.deepEqual(deposit["Invoice Amount (Exc.GST)"], { number: 150.5 });
  assert.equal("Doc ID (Deposit Invoice)" in deposit, true);
  const kept = matchingUnsentDraft([
    { pageId: "sent", number: "TEST_INV_S011", status: "Sent (Final Tax Invoice)", invoiceType: "general", docId: "old" },
    { pageId: "draft", number: "TEST_INV_S012", status: "Draft", invoiceType: "general", docId: "doc" },
    { pageId: "other", number: "TEST_INV_S013", status: "Draft", invoiceType: "deposit", docId: "" },
  ], "general");
  assert.equal(kept?.pageId, "draft");
  assert.equal(kept?.number, "TEST_INV_S012");
  assert.equal(matchingUnsentDraft([kept!], "deposit"), null);
});

test("a real send writes the PDF link and doc id, and the job status Make used", () => {
  const sent = notionSentInvoiceProperties("final", "2026-12-12", { pdfUrl: "https://drive.google.com/file/d/pdf/view", pdfId: "pdf", docId: "doc" });
  assert.deepEqual(sent.Status, { select: { name: "Sent (Final Tax Invoice)" } });
  assert.deepEqual(sent["URL Final"], { url: "https://drive.google.com/file/d/pdf/view" });
  assert.equal("Doc ID (Final Invoice)" in sent, true);
  assert.equal(JSON.stringify(sent).includes("Paid"), false);
  assert.equal(notionInvoicingJobStatus("deposit"), "Invoicing (deposit)");
  assert.equal(notionInvoicingJobStatus("stage1"), "Invoicing (Stage 1)");
  assert.equal(notionInvoicingJobStatus("stage2"), "Invoicing (Stage 2)");
  assert.equal(notionInvoicingJobStatus("final"), "Invoicing (final)");
  assert.equal(notionInvoicingJobStatus("general"), "Invoicing (final)");
  const stage = notionSentInvoiceProperties("stage1", "2026-12-12", { pdfUrl: "https://drive.google.com/file/d/pdf/view", pdfId: "pdf" });
  assert.equal("PDF ID (Satge 1)" in stage, true);
  assert.equal("URL (Stage 1)" in stage, true);
});

function invoicePage(id: string, number: string) {
  return {
    id,
    properties: {
      "Invoice ID": { title: [{ plain_text: number }] },
      Status: { select: { name: "Draft" } },
      "Invoice Type": { select: number.endsWith("018") ? { name: "Stage 1" } : null },
    },
  };
}

test("each send updates only the Notion page with that invoice number", async () => {
  const picked = invoicePageForNumber([
    { pageId: "page-15", number: "TEST_INV_S015", status: "Draft", invoiceType: "general", docId: "" },
    { pageId: "page-18", number: "TEST_INV_S018", status: "Draft", invoiceType: "stage1", docId: "" },
  ], "TEST_INV_S018");
  assert.equal("page" in picked ? picked.page.pageId : "", "page-18");
  const patched: string[] = [];
  const created: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.includes("/query")) {
      return Response.json({ results: [invoicePage("page-15", "TEST_INV_S015"), invoicePage("page-18", "TEST_INV_S018")] });
    }
    if (method === "PATCH") {
      patched.push(url);
      return Response.json({ id: "patched" });
    }
    if (method === "POST" && url.endsWith("/pages")) {
      created.push(url);
      return Response.json({ id: "page-23" });
    }
    return Response.json({}, { status: 404 });
  };
  const stage = await writeNotionInvoiceSent({
    business: "emoro",
    jobId: "job-1",
    type: "stage1",
    number: "TEST_INV_S018",
    issueDate: "2026-12-12",
    token: "token",
    fetchImpl,
    files: { pdfUrl: "https://drive.google.com/file/d/pdf18/view", pdfId: "pdf18", docId: "doc18" },
  });
  assert.equal(stage.ok, true);
  assert.equal(stage.pageId, "page-18");
  assert.equal(stage.created, false);
  assert.equal(patched.some((url) => url.includes("page-15")), false);
  assert.equal(patched.filter((url) => url.includes("page-18")).length, 1);
  const general = await writeNotionInvoiceSent({
    business: "emoro",
    jobId: "job-1",
    type: "general",
    number: "TEST_INV_S015",
    issueDate: "2026-12-12",
    token: "token",
    fetchImpl,
  });
  assert.equal(general.pageId, "page-15");
  assert.equal(patched.filter((url) => url.includes("page-18")).length, 1);
  const missing = await writeNotionInvoiceSent({
    business: "emoro",
    jobId: "job-1",
    type: "stage2",
    number: "TEST_INV_S023",
    issueDate: "2026-12-12",
    token: "token",
    fetchImpl,
  });
  assert.equal(missing.created, true);
  assert.equal(missing.pageId, "page-23");
  assert.equal(created.length, 1);
  assert.equal(patched.filter((url) => url.includes("page-23")).length, 1);
  const route = readFileSync(new URL("../src/app/jobs/api/invoice/route.ts", import.meta.url), "utf8");
  const from = route.indexOf("const noted = await writeNotionInvoiceSent");
  const send = route.slice(from, from + 1400);
  assert.match(send, /notionInvoicingJobStatus/);
  assert.equal(/if\s*\(\s*!testJob\s*\)/.test(send), false);
});
