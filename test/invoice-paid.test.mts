import assert from "node:assert/strict";
import test from "node:test";
import { draftInvoiceFolder, invoiceTemplates } from "@/lib/platform/billing/invoice-copy";
import { invoiceCompleteTick, invoicePaidJobStatus, invoicePaidPhrase, paidDateOrToday, paidFolderPair, pdfParentMove } from "@/lib/platform/billing/invoice-paid";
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
