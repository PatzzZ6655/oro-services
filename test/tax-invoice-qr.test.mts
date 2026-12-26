import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument } from "pdf-lib";
import { invoiceShowsPriceListQr, TERMS_QR_URL, taxInvoiceQrPlan } from "@/lib/platform/invoices/invoice-qr";
import { renderTaxInvoicePdf } from "@/lib/platform/invoices/tax-invoice-pdf";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

const TOKEN = "price-list-token-primary-001";
const businesses: InvoiceBusiness[] = ["emoro", "emporo"];
const kinds: InvoiceKind[] = ["general", "deposit", "final", "stage1", "stage2"];

async function pdfText(bytes: Uint8Array): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: true });
  const pdf = await task.promise;
  const pages: string[] = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => ("str" in item ? item.str : "")).join("\n"));
  }
  await pdf.destroy();
  return pages.join("\n");
}

async function pdfKeywords(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  return doc.getKeywords() ?? "";
}

function sample(business: InvoiceBusiness, kind: InvoiceKind, env?: Record<string, string | undefined>) {
  return renderTaxInvoicePdf({
    business,
    kind,
    customerName: "Test Client",
    address: "1 Test Street",
    invoiceId: business === "emoro" ? "EMB_INV_0200" : "EMP_INV_0160",
    issueDate: "2026-12-01",
    amountExGst: "1000",
    description: "Kitchen tap replacement and tidy-up.",
    env,
  });
}

test("Price List QR is only planned for General and Final invoices", () => {
  assert.equal(invoiceShowsPriceListQr("general"), true);
  assert.equal(invoiceShowsPriceListQr("final"), true);
  assert.equal(invoiceShowsPriceListQr("deposit"), false);
  assert.equal(invoiceShowsPriceListQr("stage1"), false);
  assert.equal(invoiceShowsPriceListQr("stage2"), false);
  assert.equal(TERMS_QR_URL, "https://www.orosvc.com/terms");
});

test("every Tax Invoice template renders the Terms QR and the unified reminder", async () => {
  for (const business of businesses) {
    for (const kind of kinds) {
      const bytes = await sample(business, kind, {});
      assert.equal(Buffer.from(bytes.subarray(0, 5)).toString(), "%PDF-");
      const keywords = await pdfKeywords(bytes);
      assert.match(keywords, /oro-terms-qr:https:\/\/www\.orosvc\.com\/terms/);
      const text = await pdfText(bytes);
      assert.match(text, /see QR code below/);
      assert.match(text, /Terms & Conditions/);
      assert.equal(text.includes("standard terms and conditions at orosvc.com/terms"), false);
    }
  }
});

test("General and Final invoices include the Price List QR when PRICE_LIST_TOKEN is set", async () => {
  const env = { PRICE_LIST_TOKEN: TOKEN };
  for (const business of businesses) {
    for (const kind of ["general", "final"] as const) {
      const plan = taxInvoiceQrPlan(kind, env);
      assert.equal(plan.priceListUrl, `https://www.orosvc.com/price-list/${TOKEN}`);
      const bytes = await sample(business, kind, env);
      const keywords = await pdfKeywords(bytes);
      assert.match(keywords, new RegExp(`oro-price-list-qr:https://www\\.orosvc\\.com/price-list/${TOKEN}`));
      const text = await pdfText(bytes);
      assert.match(text, /Price List/);
      assert.match(text, /Terms & Conditions/);
    }
  }
});

test("General and Final invoices omit the Price List QR when PRICE_LIST_TOKEN is unset or invalid", async () => {
  for (const env of [{}, { PRICE_LIST_TOKEN: "short" }, { PRICE_LIST_TOKEN: "bad token value!!" }]) {
    for (const kind of ["general", "final"] as const) {
      const plan = taxInvoiceQrPlan(kind, env);
      assert.equal(plan.priceListUrl, null);
      assert.equal(plan.showPriceListQr, false);
      const bytes = await sample("emoro", kind, env);
      const keywords = await pdfKeywords(bytes);
      assert.match(keywords, /oro-price-list-qr:omitted/);
      const text = await pdfText(bytes);
      assert.equal(text.includes("Price List"), false);
      assert.match(text, /Terms & Conditions/);
    }
  }
});

test("Stage and Deposit invoices never include the Price List QR even when PRICE_LIST_TOKEN is set", async () => {
  const env = { PRICE_LIST_TOKEN: TOKEN };
  for (const business of businesses) {
    for (const kind of ["deposit", "stage1", "stage2"] as const) {
      const plan = taxInvoiceQrPlan(kind, env);
      assert.equal(plan.showPriceListQr, false);
      assert.equal(plan.priceListUrl, null);
      const bytes = await sample(business, kind, env);
      const keywords = await pdfKeywords(bytes);
      assert.match(keywords, /oro-terms-qr:https:\/\/www\.orosvc\.com\/terms/);
      assert.match(keywords, /oro-price-list-qr:omitted/);
      const text = await pdfText(bytes);
      assert.equal(text.includes("Price List"), false);
      assert.match(text, /Terms & Conditions/);
    }
  }
});
