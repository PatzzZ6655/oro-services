import assert from "node:assert/strict";
import test from "node:test";

import { matchingUnsentDraft, notionDraftProperties, notionDraftStatus, notionInvoicingJobStatus } from "@/lib/platform/invoices/notion-draft";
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
