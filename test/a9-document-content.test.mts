import assert from "node:assert/strict";
import test from "node:test";
import {
  assertA9ContentMatchesConfirmation,
  extractA9DocsText,
  extractA9PdfText,
  parseA9StructuredInvoiceContent,
} from "@/lib/platform/invoices/a9-document-content";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { defaultNativeV4Modules, renderNativeV4InvoicePdf } from "@/lib/platform/invoices/native-v4-pdf";

const GENERAL_DOC = [
  "Emoro Building Pty Ltd",
  "TEST_INV_A9A",
  "Subtotal (excl. GST): 123.45",
  "GST (10%): 12.35",
  "Total (incl. GST): 135.80",
].join("\n");

const CONFIRMATION = {
  business: "emoro" as const,
  kind: "general" as const,
  invoiceNumber: "TEST_INV_A9A",
  amountExGstCents: 12345,
  amountIncGstCents: 13580,
};

test("Doc and PDF structured fields are verified separately", () => {
  const matched = assertA9ContentMatchesConfirmation({
    documentText: GENERAL_DOC,
    pdfText: GENERAL_DOC,
    ...CONFIRMATION,
  });
  assert.equal(matched.document.invoiceNumber, "TEST_INV_A9A");
  assert.equal(matched.pdf.amountIncGstCents, 13580);
});

test("Doc right and PDF wrong amount is rejected", () => {
  const pdfWrong = GENERAL_DOC.replace("135.80", "999.00");
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: GENERAL_DOC,
    pdfText: pdfWrong,
    ...CONFIRMATION,
  }), /PDF labeled/);
});

test("PDF right and Doc wrong amount is rejected", () => {
  const docWrong = GENERAL_DOC.replace("123.45", "999.00");
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: docWrong,
    pdfText: GENERAL_DOC,
    ...CONFIRMATION,
  }), /Doc labeled/);
});

test("Deposit wrong inc-GST due amount is rejected", () => {
  const deposit = [
    "Emoro Building Pty Ltd",
    "TEST_INV_DEP",
    "Project Total (Excl. GST): 123.45",
    "Deposit (Excl. GST): 37.04",
    "GST (10%): 3.70",
    "Deposit (Incl. GST): 40.74",
    "Balance (Incl. GST): 95.06",
  ].join("\n");
  const wrong = deposit.replace("Deposit (Incl. GST): 40.74", "Deposit (Incl. GST): 99.99");
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: deposit,
    pdfText: wrong,
    business: "emoro",
    kind: "deposit",
    invoiceNumber: "TEST_INV_DEP",
    amountExGstCents: 12345,
    amountIncGstCents: 13580,
  }), /deposit amount due now/);
});

test("substring false-positive trap is rejected", () => {
  const trap = [
    "Emoro Building Pty Ltd",
    "TEST_INV_A9A",
    "Notes: previous quote mentioned 123.45 and 135.80",
    "Subtotal (excl. GST): 10.00",
    "GST (10%): 1.00",
    "Total (incl. GST): 11.00",
  ].join("\n");
  const parsed = parseA9StructuredInvoiceContent(trap, "general");
  assert.equal(parsed.amountExGstCents, 1000);
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: trap,
    pdfText: GENERAL_DOC,
    ...CONFIRMATION,
  }), /Doc labeled/);
});

const ZWSP = "\u200b";

const DESIGN_A_GENERAL = [
  `ABN: 36 695 596 019 | 0489 181 188 | info.emoro@orosvc.com`,
  "SYNTH-EMB-GEN-001",
  `${ZWSP}Subtotal`,
  `${ZWSP}$765.00`,
  "GST (10%)",
  "$76.50",
  "AMOUNT DUE",
  "$841.50",
  "Account Name: Emoro Building Pty Ltd",
].join("\n");

const DESIGN_A_GENERAL_EMPORO = [
  "ABN: 63 695 532 944 | 0489 181 188 | info.emporo@orosvc.com",
  "SYNTH-EMP-GEN-001",
  "Subtotal   $765.00",
  "GST (10%)   $76.50",
  "AMOUNT DUE   $841.50",
  "Account Name: Emporo Plumbing Pty Ltd",
].join("\n");

const DESIGN_A_DEPOSIT = [
  "Account Name: Emoro Building Pty Ltd",
  "SYNTH-EMB-DEP-003",
  "Project total (excl. GST)",
  "$10,450.00",
  "Project total (incl. GST)",
  "$11,495.00",
  "Deposit subtotal (excl. GST)",
  "$3,135.00",
  "GST on deposit (10%)",
  "$313.50",
  "AMOUNT DUE NOW",
  "$3,448.50",
].join("\n");

const DESIGN_A_STAGE1 = [
  "Account Name: Emporo Plumbing Pty Ltd",
  "SYNTH-EMP-ST1-004",
  "Project total (excl. GST)",
  "$10,450.00",
  "Project total (incl. GST)",
  "$11,495.00",
  "Stage subtotal (excl. GST)",
  "$3,135.00",
  "GST (10%)",
  "$1,045.00",
  "AMOUNT DUE NOW",
  "$3,448.50",
].join("\n");

const DESIGN_A_FINAL = [
  "Account Name: Emoro Building Pty Ltd",
  "SYNTH-EMB-FIN-002",
  "Subtotal",
  "$10,450.00",
  "GST (10%)",
  "$1,045.00",
  "Project total (incl. GST)",
  "$11,495.00",
  "AMOUNT DUE",
  "$8,046.50",
].join("\n");

test("Design A general Doc and PDF parse Account Name, ZWSP, and next-line AMOUNT DUE", () => {
  const matched = assertA9ContentMatchesConfirmation({
    documentText: DESIGN_A_GENERAL,
    pdfText: DESIGN_A_GENERAL.replace(/\n/g, "\n"),
    business: "emoro",
    kind: "general",
    invoiceNumber: "SYNTH-EMB-GEN-001",
    amountExGstCents: 76500,
    amountIncGstCents: 84150,
  });
  assert.equal(matched.document.business, "emoro");
  assert.equal(matched.pdf.payableIncGstCents, 84150);
  const emporo = parseA9StructuredInvoiceContent(DESIGN_A_GENERAL_EMPORO, "general");
  assert.equal(emporo.business, "emporo");
  assert.equal(emporo.amountIncGstCents, 84150);
});

test("Design A deposit requires AMOUNT DUE NOW on the following line", () => {
  const matched = assertA9ContentMatchesConfirmation({
    documentText: DESIGN_A_DEPOSIT,
    pdfText: DESIGN_A_DEPOSIT,
    business: "emoro",
    kind: "deposit",
    invoiceNumber: "SYNTH-EMB-DEP-003",
    amountExGstCents: 1045000,
    amountIncGstCents: 1149500,
  });
  assert.equal(matched.document.payableIncGstCents, 344850);
  assert.equal(matched.pdf.gstCents, 31350);
});

test("Design A stage and final next-line payable fields parse", () => {
  const stage = parseA9StructuredInvoiceContent(DESIGN_A_STAGE1, "stage1");
  assert.equal(stage.business, "emporo");
  assert.equal(stage.payableIncGstCents, 344850);
  assert.equal(stage.amountIncGstCents, 1149500);
  const stage2 = parseA9StructuredInvoiceContent(
    DESIGN_A_STAGE1.replace("SYNTH-EMP-ST1-004", "SYNTH-EMP-ST2-005").replace("AMOUNT DUE NOW", "AMOUNT DUE"),
    "stage2",
  );
  assert.equal(stage2.payableIncGstCents, 344850);
  const finalInvoice = parseA9StructuredInvoiceContent(DESIGN_A_FINAL, "final");
  assert.equal(finalInvoice.payableIncGstCents, 804650);
  assert.equal(finalInvoice.amountExGstCents, 1045000);
});

test("Design A wrong amount on Doc or PDF still fails closed", () => {
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: DESIGN_A_GENERAL,
    pdfText: DESIGN_A_GENERAL.replace("$841.50", "$999.00"),
    business: "emoro",
    kind: "general",
    invoiceNumber: "SYNTH-EMB-GEN-001",
    amountExGstCents: 76500,
    amountIncGstCents: 84150,
  }), /PDF labeled/);
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: DESIGN_A_DEPOSIT.replace("$3,448.50", "$1.00"),
    pdfText: DESIGN_A_DEPOSIT,
    business: "emoro",
    kind: "deposit",
    invoiceNumber: "SYNTH-EMB-DEP-003",
    amountExGstCents: 1045000,
    amountIncGstCents: 1149500,
  }), /Doc deposit amount due now|Doc labeled/);
});

test("Google Docs Shift+Enter vertical tabs split Payment details identity lines", () => {
  const softBreakDoc = [
    "SYNTH-EMB-GEN-001",
    "Subtotal",
    "$765.00",
    "GST (10%)",
    "$76.50",
    "AMOUNT DUE",
    "$841.50",
    "Account Name: Emoro Building Pty Ltd\u000bReference: SYNTH-EMB-GEN-001",
  ].join("\n");
  const extracted = extractA9DocsText({
    body: {
      content: [{
        paragraph: {
          elements: [{ textRun: { content: softBreakDoc } }],
        },
      }],
    },
  });
  assert.equal(extracted.includes("\u000b"), false);
  assert.match(extracted, /Account Name: Emoro Building Pty Ltd\nReference: SYNTH-EMB-GEN-001/);
  const parsed = parseA9StructuredInvoiceContent(softBreakDoc, "general");
  assert.equal(parsed.business, "emoro");
  assert.equal(parsed.invoiceNumber, "SYNTH-EMB-GEN-001");
  assert.equal(parsed.amountIncGstCents, 84150);
  assert.throws(() => parseA9StructuredInvoiceContent(
    softBreakDoc.replace("Emoro Building Pty Ltd", "Wrong Brand Pty Ltd"),
    "general",
  ), /business identity/);
});

test("cross-brand Account Name is rejected", () => {
  assert.throws(() => parseA9StructuredInvoiceContent(
    `${DESIGN_A_GENERAL}\nAccount Name: Emporo Plumbing Pty Ltd`,
    "general",
  ), /business identity/);
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: DESIGN_A_GENERAL.replace("Account Name: Emoro Building Pty Ltd", "Account Name: Emporo Plumbing Pty Ltd"),
    pdfText: DESIGN_A_GENERAL,
    business: "emoro",
    kind: "general",
    invoiceNumber: "SYNTH-EMB-GEN-001",
    amountExGstCents: 76500,
    amountIncGstCents: 84150,
  }), /Doc business/);
});

test("extractA9PdfText leaves the caller PDF buffer intact", async () => {
  const rendered = await renderNativeV4InvoicePdf({
    business: "emoro",
    kind: "general",
    customerName: "Synthetic Customer",
    address: "1 Test Street",
    invoiceNumber: "TEST_INV_A9A",
    issueDate: "2026-12-27",
    amountExGst: "123.45",
    workCompleted: "Synthetic isolated test work.",
    recommendation: "Monitor the synthetic fixture.",
    notes: "Synthetic notes only.",
    modules: defaultNativeV4Modules(),
    dueDays: 14,
  });
  const pdfBytes = rendered.taxInvoicePdf;
  const originalLength = pdfBytes.byteLength;
  const originalSha256 = sha256PdfBytes(pdfBytes);
  assert.equal(originalLength > 0, true);
  const text = await extractA9PdfText(pdfBytes);
  assert.equal(text.length > 0, true);
  assert.equal(pdfBytes.byteLength, originalLength);
  assert.equal(sha256PdfBytes(pdfBytes), originalSha256);
});
