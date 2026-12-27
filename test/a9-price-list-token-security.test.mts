import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  PRICE_LIST_PREVIOUS_TOKENS_ENV,
  configuredPriceListTokens,
  currentPriceListUrl,
  priceListAccessDecision,
  priceListPublicText,
  buildPriceListView,
  priceListTokenAccepted,
  redactPriceListSecrets,
  redactPriceListUnknown,
} from "@/lib/platform/service-catalogue/index";
import { taxInvoiceQrPlan } from "@/lib/platform/invoices/invoice-qr";

const PRIMARY = "price-list-token-primary-01";
const GRACE = "price-list-token-previous-02";
const ROTATED_OUT = "price-list-token-rotated-03";
const UNKNOWN = "price-list-token-unknown-99";

test("valid active token is allowed and missing or invalid tokens fail closed", () => {
  const env = { PRICE_LIST_TOKEN: PRIMARY, PRICE_LIST_TOKEN_PREVIOUS: GRACE };
  assert.deepEqual(priceListAccessDecision(PRIMARY, env), { allowed: true, status: 200, reason: "ok" });
  assert.deepEqual(priceListAccessDecision("", env), { allowed: false, status: 401, reason: "missing" });
  assert.deepEqual(priceListAccessDecision(null, env), { allowed: false, status: 401, reason: "missing" });
  assert.deepEqual(priceListAccessDecision(UNKNOWN, env), { allowed: false, status: 403, reason: "invalid" });
  assert.deepEqual(priceListAccessDecision(PRIMARY, {}), { allowed: false, status: 403, reason: "unconfigured" });
  assert.equal(priceListTokenAccepted(PRIMARY, env), true);
});

test("rotation keeps configured grace tokens and immediately rejects rotated-out tokens", () => {
  const during = {
    PRICE_LIST_TOKEN: PRIMARY,
    PRICE_LIST_TOKEN_PREVIOUS: GRACE,
    PRICE_LIST_PREVIOUS_TOKENS: GRACE,
  };
  assert.equal(PRICE_LIST_PREVIOUS_TOKENS_ENV, "PRICE_LIST_PREVIOUS_TOKENS");
  assert.deepEqual(configuredPriceListTokens(during), [PRIMARY, GRACE]);
  assert.equal(priceListTokenAccepted(GRACE, during), true);
  assert.equal(priceListAccessDecision(GRACE, during).allowed, true);
  assert.equal(currentPriceListUrl(during)?.includes(PRIMARY), true);
  assert.equal(currentPriceListUrl(during)?.includes(GRACE), false);

  const after = { PRICE_LIST_TOKEN: PRIMARY };
  assert.equal(priceListTokenAccepted(GRACE, after), false);
  assert.equal(priceListTokenAccepted(ROTATED_OUT, after), false);
  assert.deepEqual(priceListAccessDecision(GRACE, after), { allowed: false, status: 403, reason: "invalid" });
  assert.deepEqual(priceListAccessDecision(ROTATED_OUT, after), { allowed: false, status: 403, reason: "invalid" });
});

test("zero-leak redaction strips tokens, query tokens, and PDF bodies from logs, errors, outbox, and public responses", () => {
  const env = { PRICE_LIST_TOKEN: PRIMARY, PRICE_LIST_TOKEN_PREVIOUS: GRACE };
  const leaked = `open /price-list/${PRIMARY}?token=${GRACE} body=${"A".repeat(96)}`;
  const redacted = redactPriceListSecrets(leaked, env);
  assert.equal(redacted.includes(PRIMARY), false);
  assert.equal(redacted.includes(GRACE), false);
  assert.equal(redacted.includes("?token=" + GRACE), false);
  assert.match(redacted, /\[redacted/);

  const error = new Error(`failed token=${PRIMARY} pdf=${"B".repeat(90)}`);
  const safeError = redactPriceListSecrets(error.message, env);
  assert.equal(safeError.includes(PRIMARY), false);
  assert.equal(safeError.includes("B".repeat(90)), false);

  const outbox = redactPriceListUnknown({
    recipient: "test@example.invalid",
    token: PRIMARY,
    priceListUrl: `https://www.orosvc.com/price-list/${PRIMARY}`,
    contentBase64: "C".repeat(120),
    nested: { query: `?token=${GRACE}` },
  }, env) as Record<string, unknown>;
  const serialised = JSON.stringify(outbox);
  assert.equal(serialised.includes(PRIMARY), false);
  assert.equal(serialised.includes(GRACE), false);
  assert.equal(serialised.includes("C".repeat(120)), false);

  const publicText = priceListPublicText(buildPriceListView());
  assert.equal(publicText.includes("PRICE_LIST_TOKEN"), false);
  assert.equal(publicText.includes(PRIMARY), false);
  const plan = taxInvoiceQrPlan("general", env);
  assert.equal(JSON.stringify({ showPriceListQr: plan.showPriceListQr, termsUrl: plan.termsUrl }).includes(PRIMARY), false);

  const source = [
    "src/lib/platform/service-catalogue/price-list-token.ts",
    "src/proxy.ts",
    "src/app/price-list/[token]/page.tsx",
  ].map((path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8")).join("\n");
  assert.equal(source.includes("console.log"), false);
  assert.equal(source.includes("console.error"), false);
  assert.match(source, /timingSafeEqual/);
});
