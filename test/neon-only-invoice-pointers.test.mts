import assert from "node:assert/strict";
import test from "node:test";
import { ownedInvoicePointers, loadOwnedInvoicePointers, type OwnedInvoicePointer } from "@/lib/platform/invoices/owned-invoice-pointers";
import type { Query } from "@/lib/jobs/queries";

const parent = "11111111111141118111111111111111";
const other = "22222222222242228222222222222222";
const row = (invoice_type: string, invoice_number = "EMB_INV_0100") => ({ notion_id: parent, invoice_type, invoice_number });
function doc(label: string, external_id: string | null, url: string | null = null, parent_id = parent, business = "emoro"): OwnedInvoicePointer {
  return { parent_id, business, label, external_id, url };
}
for (const [kind, prefix] of [["Deposit","deposit"], ["Stage 1","stage_1"], ["Stage 2","stage_2"], ["Final","final"]] as const) {
  test(`Neon-only ${kind} gets its own original doc and PDF, not another stage`, () => {
    assert.deepEqual(ownedInvoicePointers(row(kind), "emoro", [
      doc(`${prefix}_doc`, "doc-original"), doc(`${prefix}_pdf`, "pdf-original"),
      doc(`${prefix}_url`, null, "https://drive.google.com/file/d/pdf-original/view?usp=drivesdk"),
      doc("general_doc", "unrelated-doc"),
    ]), { docId: "doc-original", pdfId: "pdf-original" });
  });
}
test("legacy General has general_doc and final PDF; URL-only files stay readable", () => {
  assert.deepEqual(ownedInvoicePointers(row(""), "emoro", [
    doc("general_doc", "general-doc"), doc("final_url", null, "https://drive.google.com/file/d/general-pdf/view"),
    doc("deposit_pdf", "unrelated-pdf"),
  ]), { docId: "general-doc", pdfId: "general-pdf" });
});
test("unknown missing pointers are not supplied from another stage", () => {
  assert.deepEqual(ownedInvoicePointers(row("Stage 2"), "emoro", [doc("stage_1_doc", "other-doc"), doc("final_pdf", "other-pdf")]), {docId:"",pdfId:""});
});
test("cross-brand, cross-parent, duplicate, and conflicting PDF pointers fail closed", () => {
  for (const entries of [
    [doc("general_doc", "wrong-brand", null, parent, "emporo")],
    [doc("general_doc", "wrong-parent", null, other)],
    [doc("general_doc", "first"),doc("general_doc", "second")],
    [doc("final_pdf", "first"),doc("final_url",null,"https://drive.google.com/file/d/second/view")],
    [doc("final_url",null,"https://example.com/file/d/second/view")],
  ]) assert.throws(() => ownedInvoicePointers(row(""), "emoro", entries));
});
test("reads the exact attached parents on a single read query and maps by the invoice ID", async () => {
  let calls = 0;
  const query = (async (sql: string, params: unknown[]) => {
    calls++;
    assert.match(sql,/SELECT parent_id, business, label, external_id, url/);
    assert.match(sql,/parent_kind='invoice'/);
    assert.deepEqual(params, [[parent,other]]);
    return [doc("deposit_doc","d1"),doc("deposit_pdf","p1"),doc("stage_2_doc","d2",null,other),doc("stage_2_pdf","p2",null,other)];
  }) as Query;
  const result = await loadOwnedInvoicePointers(query,"emoro",[row("Deposit"),{...row("Stage 2"),notion_id:other}]);
  assert.equal(calls,1);
  assert.deepEqual(result.get(parent),{docId:"d1",pdfId:"p1"});
  assert.deepEqual(result.get(other),{docId:"d2",pdfId:"p2"});
});
