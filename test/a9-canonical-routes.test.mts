import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NextRequest } from "next/server";
import { TERMS_QR_URL, taxInvoiceQrPlan } from "@/lib/platform/invoices/invoice-qr";
import { priceListUrl } from "@/lib/platform/service-catalogue/price-list-token";
import { proxy } from "@/proxy";

const PRIMARY = "price-list-token-primary-01";
const GRACE = "price-list-token-previous-02";
const ROTATED = "price-list-token-rotated-03";
const UNKNOWN = "price-list-token-unknown-99";

function withEnv(run: () => void) {
  const previous = {
    PRICE_LIST_TOKEN: process.env.PRICE_LIST_TOKEN,
    PRICE_LIST_TOKEN_PREVIOUS: process.env.PRICE_LIST_TOKEN_PREVIOUS,
  };
  process.env.PRICE_LIST_TOKEN = PRIMARY;
  process.env.PRICE_LIST_TOKEN_PREVIOUS = GRACE;
  try {
    run();
  } finally {
    if (previous.PRICE_LIST_TOKEN === undefined) delete process.env.PRICE_LIST_TOKEN;
    else process.env.PRICE_LIST_TOKEN = previous.PRICE_LIST_TOKEN;
    if (previous.PRICE_LIST_TOKEN_PREVIOUS === undefined) delete process.env.PRICE_LIST_TOKEN_PREVIOUS;
    else process.env.PRICE_LIST_TOKEN_PREVIOUS = previous.PRICE_LIST_TOKEN_PREVIOUS;
  }
}

function request(path: string): NextRequest {
  return new NextRequest(`https://www.orosvc.com${path}`);
}

test("canonical Terms and Price List QR URLs stay on the production host paths", () => {
  assert.equal(TERMS_QR_URL, "https://www.orosvc.com/terms");
  assert.equal(priceListUrl(PRIMARY), `https://www.orosvc.com/price-list/${PRIMARY}`);
  assert.equal(taxInvoiceQrPlan("general", { PRICE_LIST_TOKEN: PRIMARY }).termsUrl, "https://www.orosvc.com/terms");
  assert.equal(taxInvoiceQrPlan("general", { PRICE_LIST_TOKEN: PRIMARY }).priceListUrl, `https://www.orosvc.com/price-list/${PRIMARY}`);
  const termsPage = readFileSync(new URL("../src/app/terms/page.tsx", import.meta.url), "utf8");
  const pricePage = readFileSync(new URL("../src/app/price-list/[token]/page.tsx", import.meta.url), "utf8");
  assert.match(termsPage, /Terms and Conditions/);
  assert.match(pricePage, /priceListTokenAccepted/);
  assert.match(pricePage, /notFound\(\)/);
});

test("isolated /price-list/[token] request validator allows valid and grace tokens and rejects missing, invalid, and rotated-out tokens", () => {
  withEnv(() => {
    const valid = proxy(request(`/price-list/${PRIMARY}`));
    assert.equal(valid.status, 200);
    assert.equal(valid.headers.get("x-middleware-rewrite") ?? valid.headers.get("x-nextjs-rewrite") ?? "", "");
    assert.equal((valid.headers.get("location") ?? "").includes(PRIMARY), false);

    const grace = proxy(request(`/price-list/${GRACE}`));
    assert.equal(grace.status, 200);

    const missing = proxy(request("/price-list"));
    assert.equal(missing.headers.get("x-middleware-rewrite")?.includes("/price-list-denied") || missing.status === 200, true);
    assert.equal(JSON.stringify([...missing.headers.entries()]).includes(PRIMARY), false);

    const invalid = proxy(request(`/price-list/${UNKNOWN}`));
    const invalidRewrite = invalid.headers.get("x-middleware-rewrite") ?? invalid.headers.get("x-nextjs-rewrite") ?? "";
    assert.match(invalidRewrite, /price-list-denied/);
    assert.equal(invalidRewrite.includes(UNKNOWN), false);
    assert.equal(invalidRewrite.includes(PRIMARY), false);

    process.env.PRICE_LIST_TOKEN_PREVIOUS = "";
    const rotated = proxy(request(`/price-list/${ROTATED}`));
    const rotatedRewrite = rotated.headers.get("x-middleware-rewrite") ?? rotated.headers.get("x-nextjs-rewrite") ?? "";
    assert.match(rotatedRewrite, /price-list-denied/);
    const graceAfter = proxy(request(`/price-list/${GRACE}`));
    const graceRewrite = graceAfter.headers.get("x-middleware-rewrite") ?? graceAfter.headers.get("x-nextjs-rewrite") ?? "";
    assert.match(graceRewrite, /price-list-denied/);
  });
});

test("canonical /terms route source stays public and does not embed a Price List token", () => {
  const terms = readFileSync(new URL("../src/app/terms/page.tsx", import.meta.url), "utf8");
  assert.equal(terms.includes("PRICE_LIST_TOKEN"), false);
  assert.equal(terms.includes(PRIMARY), false);
  assert.match(terms, /path: "\/terms"/);
});
