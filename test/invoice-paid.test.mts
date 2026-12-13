import assert from "node:assert/strict";
import test from "node:test";
import { draftInvoiceFolder, invoiceTemplates } from "@/lib/platform/billing/invoice-copy";
import { currentInvoicePdfUrl, invoiceCompleteTick, invoicePaidJobStatus, invoicePaidPhrase, notionPaidStatus, paidDateOrToday, paidFolderPair, paidPdfResult, pdfParentMove } from "@/lib/platform/billing/invoice-paid";
import { notionPaidProperties, notionUndoPaidProperties } from "@/lib/platform/invoices/make-file";
import { mapStatus } from "@/lib/job-status/map";
import { movePdfParent, type DriveFile } from "@/lib/platform/drive/invoice-move";
import { receivedInvoiceFolder, recentInvoiceFolder } from "@/lib/platform/drive/quote-pdf";

const recent = recentInvoiceFolder.emoro;
const received = receivedInvoiceFolder.emoro;

function file(parents: string[]): DriveFile {
  return { id: "pdf-1", name: "TEST_INV_S001_address.pdf", mimeType: "application/pdf", parents, trashed: false };
}

test("paid moves only between Recently and Received, and a second move does nothing", async () => {
  assert.equal(invoicePaidPhrase("2026-12-07"), "Paid 7 Dec 2026");
  assert.equal(paidDateOrToday("", new Date("2026-12-07T00:00:00Z")), "2026-12-07");
  assert.equal(paidDateOrToday("2026-12-01"), "2026-12-01");
  assert.equal(invoiceCompleteTick("general"), true);
  assert.equal(invoiceCompleteTick(""), true);
  assert.equal(invoiceCompleteTick("final"), false);
  assert.equal(invoicePaidJobStatus("deposit", false), "Invoicing (deposit)_received");
  assert.equal(invoicePaidJobStatus("stage1", false), "Invoicing (Stage 1)_received");
  assert.equal(invoicePaidJobStatus("stage2", false), "Invoicing (Stage 2)_received");
  assert.equal(invoicePaidJobStatus("final", false), "Complete");
  assert.equal(invoicePaidJobStatus("general", false), null);
  assert.equal(invoicePaidJobStatus("general", true), "Complete");
  for (const label of ["Invoicing (deposit)_received", "Invoicing (Stage 1)_received", "Invoicing (Stage 2)_received", "Complete"]) {
    assert.equal(mapStatus(label)?.label, label);
  }
  assert.deepEqual(paidFolderPair("emoro", "receive"), { from: recent, to: received });
  assert.deepEqual(paidFolderPair("emporo", "undo"), { from: receivedInvoiceFolder.emporo, to: recentInvoiceFolder.emporo });
  assert.deepEqual(pdfParentMove({ parents: [recent], from: recent, to: received }), { add: received, remove: recent });
  assert.deepEqual(pdfParentMove({ parents: [received], from: recent, to: received }), { already: true });
  assert.equal("blocked" in pdfParentMove({ parents: [invoiceTemplates.emoro.general], from: recent, to: received }), true);
  assert.equal("blocked" in pdfParentMove({ parents: [draftInvoiceFolder.emoro], from: recent, to: received }), true);
  assert.equal("blocked" in pdfParentMove({ parents: ["somewhere-else"], from: recent, to: received }), true);
  const calls: { url: string; method: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), method: init?.method ?? "GET" });
    return Response.json({ id: "pdf-1", parents: [received] });
  };
  const moved = await movePdfParent({ token: "access", file: file([recent]), from: recent, to: received, fetchImpl });
  assert.equal(moved.moved, true);
  assert.equal(calls[0]?.method, "PATCH");
  assert.equal(calls[0]?.url.includes(`addParents=${received}`), true);
  assert.equal(calls[0]?.url.includes(`removeParents=${recent}`), true);
  assert.equal(calls[0]?.url.includes("/copy"), false);
  const again = await movePdfParent({ token: "access", file: file([received]), from: recent, to: received, fetchImpl });
  assert.equal(again.already, true);
  assert.equal(calls.length, 1);
});

test("mark paid writes the Paid status for each type, and the result line names the PDF move", () => {
  assert.equal(notionPaidStatus("deposit"), "Paid (Deposit)_Webhook");
  assert.equal(notionPaidStatus("stage1"), "Paid (Stage 1)");
  assert.equal(notionPaidStatus("stage2"), "Paid (Stage 2)");
  assert.equal(notionPaidStatus("final"), "Paid (Final)");
  assert.equal(notionPaidStatus("general"), "Paid (Final)");
  assert.equal(paidPdfResult(false), "PDF moved to Received.");
  assert.equal(paidPdfResult(true), "PDF already moved.");
  assert.equal(currentInvoicePdfUrl("1m5-rl3F5lhDrRLyc59VBv-EKXwmweQxk"), "https://drive.google.com/file/d/1m5-rl3F5lhDrRLyc59VBv-EKXwmweQxk/view");
  assert.equal(currentInvoicePdfUrl("  "), "");
  assert.deepEqual(notionPaidProperties("general", "2026-12-13"), {
    Status: { select: { name: "Paid (Final)" } },
    "Paid Date": { date: { start: "2026-12-13" } },
  });
  assert.deepEqual(notionUndoPaidProperties("general"), {
    Status: { select: { name: "Sent (Final Tax Invoice)" } },
    "Paid Date": { date: null },
  });
  assert.equal((notionUndoPaidProperties("deposit").Status as { select: { name: string } }).select.name, "Sent (Deposit Tax Invoice)");
});
