import assert from "node:assert/strict";
import test from "node:test";
import { invoiceSaveTarget, renderInvoicePreview } from "@/lib/platform/invoices/pdf";

test("a shadow invoice names the live Recently folder and does not save the file", async () => {
  const target = invoiceSaveTarget({ business: "emoro", printed: "EMB_INV_0170", address: "6 Maple Gr, MITCHAM", issueDate: "2026-12-01" });
  assert.equal(target.folder, "Emoro Tax Invoice / Emoro Recently");
  assert.equal(target.fileName, "EMB_INV_0170_6 Maple Gr, MITCHAM_2026-12-01_Emoro Building.pdf");
  assert.equal(target.saved, false);
  const plumbing = invoiceSaveTarget({ business: "emporo", printed: "EMP_INV_0138_D", address: "7A Cohuna St, Broadmeadows", issueDate: "2026-12-01" });
  assert.equal(plumbing.folder, "Emporo Tax Invoice / Emporo Recently");
  const bytes = await renderInvoicePreview({
    business: "emoro",
    printed: "EMB_INV_0170",
    customer: "Test Client",
    address: "6 Maple Gr, MITCHAM",
    description: "Carpet",
    amountEx: "1000.00",
    gst: "100.00",
    total: "1100.00",
    due: "2026-12-31",
    folder: target.folder,
    fileName: target.fileName,
  });
  assert.equal(Buffer.from(bytes.subarray(0, 5)).toString(), "%PDF-");
  const source = await import("node:fs/promises").then((fs) => fs.readFile(new URL("../src/lib/platform/invoices/pdf.ts", import.meta.url), "utf8"));
  assert.equal(source.includes("googleapis.com"), false);
  assert.equal(source.includes("Dear Jean"), false);
});
