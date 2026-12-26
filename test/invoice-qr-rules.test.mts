import assert from "node:assert/strict";
import test from "node:test";
import type { InvoiceKind } from "@/lib/platform/invoices/tokens";
import {
  TERMS_QR_URL,
  invoiceShowsPriceListQr,
  taxInvoiceQrPlan,
} from "@/lib/platform/invoices/invoice-qr";
import { priceListTokenAccepted } from "@/lib/platform/service-catalogue/price-list-token";

// Synthetic fixtures only: no environment tokens, customer or bank data.
const PRIMARY = "test-qr-primary-0001";
const PREVIOUS = "test-qr-previous-0002";
const KINDS = ["general", "final", "deposit", "stage1", "stage2"] as const satisfies readonly InvoiceKind[];

test("all five Tax Invoice types use the same canonical Terms URL", () => {
  assert.equal(TERMS_QR_URL, "https://www.orosvc.com/terms");
  for (const kind of KINDS) {
    assert.equal(taxInvoiceQrPlan(kind, {}).termsUrl, TERMS_QR_URL);
    assert.equal(taxInvoiceQrPlan(kind, { PRICE_LIST_TOKEN: PRIMARY }).termsUrl, TERMS_QR_URL);
  }
});

test("Price List eligibility is limited to General and Final", () => {
  for (const kind of KINDS) {
    const expected = kind === "general" || kind === "final";
    const plan = taxInvoiceQrPlan(kind, { PRICE_LIST_TOKEN: PRIMARY });
    assert.equal(invoiceShowsPriceListQr(kind), expected);
    assert.equal(plan.kind, kind);
    assert.equal(plan.showPriceListQr, expected);
    assert.equal(plan.priceListUrl, expected ? `https://www.orosvc.com/price-list/${PRIMARY}` : null);
  }
});

test("missing or malformed primary token omits Price List for every invoice type", () => {
  const invalid = [undefined, "", "   ", "short", "a".repeat(129), "invalid/token-value", "invalid token value"];
  for (const kind of KINDS) {
    for (const value of invalid) {
      const plan = taxInvoiceQrPlan(kind, { PRICE_LIST_TOKEN: value, PRICE_LIST_TOKEN_PREVIOUS: PREVIOUS });
      assert.equal(plan.showPriceListQr, false);
      assert.equal(plan.priceListUrl, null);
      assert.equal(plan.termsUrl, TERMS_QR_URL);
    }
  }
});

test("a previous token alone cannot enable a new Price List QR or open the disabled page", () => {
  const env = { PRICE_LIST_TOKEN_PREVIOUS: PREVIOUS };
  for (const kind of KINDS) {
    assert.equal(taxInvoiceQrPlan(kind, env).priceListUrl, null);
  }
  assert.equal(priceListTokenAccepted(PREVIOUS, env), false);
});

test("rotation preserves the old link but only embeds the current primary in new invoices", () => {
  const env = { PRICE_LIST_TOKEN: PRIMARY, PRICE_LIST_TOKEN_PREVIOUS: PREVIOUS };
  assert.equal(priceListTokenAccepted(PREVIOUS, env), true);
  for (const kind of ["general", "final"] as const) {
    const plan = taxInvoiceQrPlan(kind, env);
    assert.equal(plan.priceListUrl, `https://www.orosvc.com/price-list/${PRIMARY}`);
    assert.equal(plan.priceListUrl?.includes(PREVIOUS), false);
  }
});

test("progress claims never expose a Price List URL even when the token is configured", () => {
  for (const kind of ["deposit", "stage1", "stage2"] as const) {
    const plan = taxInvoiceQrPlan(kind, { PRICE_LIST_TOKEN: PRIMARY, PRICE_LIST_TOKEN_PREVIOUS: PREVIOUS });
    assert.deepEqual(plan, { kind, termsUrl: TERMS_QR_URL, priceListUrl: null, showPriceListQr: false });
  }
});

test("primary token length boundaries and preview-origin behavior use the existing URL builder", () => {
  for (const token of ["a".repeat(16), "a".repeat(128)]) {
    const plan = taxInvoiceQrPlan("general", { PRICE_LIST_TOKEN: token }, "https://preview.example/");
    assert.equal(plan.priceListUrl, `https://preview.example/price-list/${token}`);
    assert.equal(plan.termsUrl, TERMS_QR_URL);
  }
});
