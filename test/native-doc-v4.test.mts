import assert from "node:assert/strict";
import test from "node:test";
import {
  nativeV4CopyBatch,
  planNativeV4BankColumns,
  planNativeV4PriceListQr,
  planNativeV4Spacing,
  planNativeV4Style,
  planNativeV4TermsQr,
  type NativeInvoiceSnapshot,
} from "@/lib/platform/invoices/native-doc-v4";
import { taxInvoiceQrPlan } from "@/lib/platform/invoices/invoice-qr";
import { invoiceTemplates } from "@/lib/platform/billing/invoice-copy";
import { A8_ISOLATED_FOLDER_ID, FENCE_TEMPLATE_ID, nativeV4MappingFromCopyIds } from "@/lib/platform/invoices/native-v4-ids";

const TEST_GATE = {
  mapping: nativeV4MappingFromCopyIds(["test-copy", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9", "c10"])!,
  isolatedFolderId: A8_ISOLATED_FOLDER_ID,
  copyParentFolderId: A8_ISOLATED_FOLDER_ID,
  business: "emoro" as const,
  kind: "general" as const,
};
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

const fixtureUri = "https://example.invalid/fixture-qr.png";
const p = (start: number, content: string, image = false) => ({
  startIndex: start,
  endIndex: start + content.length + Number(image),
  paragraph: { elements: [
    ...(image ? [{ startIndex: start, endIndex: start + 1, inlineObjectElement: true }] : []),
    { startIndex: start + Number(image), endIndex: start + Number(image) + content.length, textRun: { content } },
  ] },
});
const cell = (...content: ReturnType<typeof p>[]) => ({ content });
type FixtureElement = NativeInvoiceSnapshot["content"][number];
type FixtureTable = NonNullable<FixtureElement["table"]>;
type FixtureCell = FixtureTable["tableRows"][number]["tableCells"][number];
const table = (startIndex: number, endIndex: number, rows: { tableCells: FixtureCell[] }[]) => ({
  startIndex, endIndex, table: { rows: rows.length, columns: rows[0].tableCells.length, tableRows: rows },
});
const row = (...tableCells: FixtureCell[]) => ({ tableCells });

function fixture(business: InvoiceBusiness, kind: InvoiceKind, state: "legacy" | "bank" | "terms" = "legacy"): NativeInvoiceSnapshot {
  const company = business === "emoro" ? "Emoro Building Pty Ltd" : "Emporo Plumbing Pty Ltd";
  const header = table(2, 100, [
    row(cell(p(5, "\n", true)), cell(p(8, "TAX INVOICE\n"))),
    row({ ...cell(p(25, "ABN: TEST / Phone: TEST / Email: TEST\n")), tableCellStyle: { columnSpan: 2 } }, cell(p(90, "\n"))),
  ]);
  const body = table(101, 300, [
    row({ ...cell(p(110, "Recommendation\nExisting optional recommendation text.\n")), tableCellStyle: { borderTop: { width: { magnitude: .75 } } } }),
    row(cell(p(210, "NOTES\nINVESTIGATIVE REPAIRS\nQUALITY ASSURANCE\n"))),
  ]);
  let bank;
  if (kind === "deposit" || kind === "stage1" || kind === "stage2") {
    const left = cell(p(310, "Account Name: " + company + "\n"), ...(state === "legacy" ?
      [p(360, "BSB: 000-000      Account Number: 000000\n")] :
      [p(360, "BSB: 000-000\n"), p(380, "Account Number: 000000\n")]));
    bank = table(301, 450, [state === "legacy" ? row(left) : row(left, cell(p(420, "\n")))]);
  } else {
    const qr = state === "terms" ?
      cell(p(420, "\n", true), p(422, "Terms\n")) :
      cell(p(420, "\n", true), p(422, "Terms & Conditions:\n"), p(442, "orosvc.com/terms\n"));
    const payment = table(305, 490, [
      row(cell(p(310, "Account Name:\n")), cell(p(330, company + "\n")), cell(p(410, "\n")), qr),
      row(cell(p(460, "BSB:\n")), cell(p(466, "000-000\n")), cell(p(474, "\n")), cell(p(476, "\n"))),
      row(cell(p(480, "Account Number:\n")), cell(p(500, "000000\n")), cell(p(510, "\n")), cell(p(512, "\n"))),
    ]);
    bank = table(301, 520, [row({ content: [payment] })]);
  }
  return { documentId: "test-copy", revisionId: "test-revision", tabId: "t.0", parentFolderId: A8_ISOLATED_FOLDER_ID, content: [p(1, "\n"), header, p(100, "\n"), body, p(300, "\n"), bank, p(bank.endIndex, "\n")] };
}

test("native style covers both brands and all five active kinds; only the header accent differs", () => {
  for (const kind of ["general", "deposit", "stage1", "stage2", "final"] as const) {
    const emoro = planNativeV4Style(fixture("emoro", kind), "emoro");
    const emporo = planNativeV4Style(fixture("emporo", kind), "emporo");
    assert.deepEqual(emoro.slice(0, -1), emporo.slice(0, -1));
    assert.notDeepEqual(emoro.at(-1), emporo.at(-1));
    assert.deepEqual(Object.keys(emoro[0]), ["updateTextStyle"]);
    assert.match(JSON.stringify(emoro), /"rgbColor":\{"red":0,"green":0,"blue":0\}/);
    assert.ok(emoro.every(r => Object.keys(r).every(k => /^update(TableCell|Text)Style$/.test(k))));
    assert.doesNotMatch(JSON.stringify(emoro), /Recommendation|Account Number|000-000|NOTES/);
  }
});

test("copy migration is revision-locked and rejects the source document", () => {
  const d = fixture("emoro", "general");
  assert.throws(() => nativeV4CopyBatch(d.documentId, d, [], TEST_GATE), /separate invoice test copy|Original|matching/);
  assert.throws(() => nativeV4CopyBatch(invoiceTemplates.emoro.general, { ...d, revisionId: "" }, [], TEST_GATE), /fresh revision/);
  for (const row of Object.values(invoiceTemplates)) for (const id of Object.values(row)) {
    assert.throws(() => nativeV4CopyBatch(invoiceTemplates.emoro.general, { ...d, documentId: id }, [], TEST_GATE), /Original|mapped|read-only|separate invoice/);
  }
  assert.throws(() => nativeV4CopyBatch(invoiceTemplates.emoro.general, { ...d, documentId: FENCE_TEMPLATE_ID }, [], TEST_GATE), /Original|mapped|read-only|separate invoice/);
  assert.deepEqual(nativeV4CopyBatch(invoiceTemplates.emoro.general, d, [{ updateTextStyle: {} }], TEST_GATE), {
    documentId: "test-copy", requests: [{ updateTextStyle: {} }], writeControl: { requiredRevisionId: "test-revision" },
  });
  assert.throws(() => planNativeV4Style(d, "emporo"), /company could not be verified/);
});

test("deposit and stage bank migration only replaces the separator, keeps both bank values, and builds QR cell", () => {
  for (const business of ["emoro", "emporo"] as const) {
    for (const kind of ["deposit", "stage1", "stage2"] as const) {
      const d = fixture(business, kind);
      const requests = planNativeV4BankColumns(d, business, kind);
      const prefix = "BSB: 000-000".length;
      assert.deepEqual(requests[0], { deleteContentRange: { range: { startIndex: 360 + prefix, endIndex: 360 + prefix + 6, tabId: "t.0" } } });
      assert.deepEqual(requests[1], { insertText: { location: { index: 360 + prefix, tabId: "t.0" }, text: "\n" } });
      assert.ok(requests.some(r => "insertTableColumn" in r));
      const columnRequests = requests.filter(r => "updateTableColumnProperties" in r);
      assert.equal(columnRequests.length, 2);
      assert.match(JSON.stringify(columnRequests), /"tableColumnProperties"/);
      assert.doesNotMatch(JSON.stringify(requests), /000-000|000000/);
      assert.throws(() => planNativeV4BankColumns(fixture(business, kind, "bank"), business, kind), /Unexpected legacy/);
      const qr = planNativeV4TermsQr(fixture(business, kind, "bank"), business, kind, fixtureUri);
      assert.ok(qr.some(r => "insertInlineImage" in r));
      assert.match(JSON.stringify(qr), /"text":"\\nTerms"/);
      assert.match(JSON.stringify(qr), /"magnitude":38/);
      assert.throws(() => planNativeV4TermsQr(d, business, kind, fixtureUri), /Unexpected empty QR cell/);
    }
  }
  assert.deepEqual(planNativeV4BankColumns(fixture("emoro", "general"), "emoro", "general"), []);
});

test("General/Final replace only the existing Terms QR and label with native inline image", () => {
  for (const business of ["emoro", "emporo"] as const) {
    for (const kind of ["general", "final"] as const) {
      const requests = planNativeV4TermsQr(fixture(business, kind), business, kind, fixtureUri);
      assert.deepEqual(requests[0], { deleteContentRange: { range: { startIndex: 422, endIndex: 458, tabId: "t.0" } } });
      assert.deepEqual(requests[1], { insertText: { location: { index: 422, tabId: "t.0" }, text: "Terms" } });
      assert.deepEqual(requests[2], { deleteContentRange: { range: { startIndex: 420, endIndex: 421, tabId: "t.0" } } });
      assert.match(JSON.stringify(requests[3]), /"uri":"https:\/\/example.invalid\/fixture-qr.png"/);
      assert.throws(() => planNativeV4TermsQr(fixture(business, kind, "terms"), business, kind, fixtureUri), /Unexpected existing/);
    }
  }
});

test("optional Price List cell is used only on General/Final with eligible plan and a securely supplied image", () => {
  for (const kind of ["general", "final", "deposit", "stage1", "stage2"] as const) {
    const d = fixture("emoro", kind, "terms");
    assert.deepEqual(planNativeV4PriceListQr(d, "emoro", taxInvoiceQrPlan(kind, {}), fixtureUri), []);
    if (kind === "general" || kind === "final") {
      const plan = { kind, showPriceListQr: true };
      const requests = planNativeV4PriceListQr(d, "emoro", plan, fixtureUri);
      assert.deepEqual(requests[0], { insertText: { location: { index: 410, tabId: "t.0" }, text: "\nPrice List" } });
      assert.match(JSON.stringify(requests), /"magnitude":38/);
      assert.throws(() => planNativeV4PriceListQr(d, "emoro", plan), /image is missing/);
    } else assert.throws(() => planNativeV4PriceListQr(d, "emoro", { kind, showPriceListQr: true }, fixtureUri), /not eligible/);
  }
});

test("spacing only changes blank body spacers and uses the verified staged page margins", () => {
  const d = fixture("emoro", "stage1");
  const requests = planNativeV4Spacing(d, "emoro", "stage1");
  assert.deepEqual(requests[0], { updateDocumentStyle: {
    documentStyle: { marginTop: { magnitude: 36, unit: "PT" }, marginBottom: { magnitude: 30, unit: "PT" } },
    fields: "marginTop,marginBottom",
  } });
  assert.equal(requests.length, 7);
  assert.match(JSON.stringify(requests), /"magnitude":5/);
  assert.doesNotMatch(JSON.stringify(requests), /"startIndex":110|"startIndex":210|"startIndex":310/);
});
