import assert from "node:assert/strict";
import test from "node:test";
import {
  assertA9ContentMatchesConfirmation,
  parseA9StructuredInvoiceContent,
} from "@/lib/platform/invoices/a9-document-content";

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
