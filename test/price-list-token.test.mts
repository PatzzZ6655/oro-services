import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  PRICE_LIST_PATH_PREFIX,
  PRICE_LIST_TOKEN_ENV,
  PRICE_LIST_TOKEN_PREVIOUS_ENV,
  PRICE_LIST_PREVIOUS_TOKENS_ENV,
  configuredPriceListTokens,
  currentPriceListUrl,
  priceListPath,
  priceListTokenAccepted,
  priceListTokensEqual,
  priceListUrl,
  primaryPriceListToken,
} from "@/lib/platform/service-catalogue/index";

const PRIMARY = "price-list-token-primary-01";
const PREVIOUS = "price-list-token-previous-02";
const OTHER = "price-list-token-unknown-99";

test("a valid primary token is accepted and a grace token still works after rotation", () => {
  const env = {
    PRICE_LIST_TOKEN: PRIMARY,
    PRICE_LIST_TOKEN_PREVIOUS: PREVIOUS,
  };
  assert.equal(priceListTokenAccepted(PRIMARY, env), true);
  assert.equal(priceListTokenAccepted(PREVIOUS, env), true);
  assert.equal(priceListTokenAccepted(`  ${PRIMARY}  `, env), true);
  assert.deepEqual(configuredPriceListTokens(env), [PRIMARY, PREVIOUS]);
  assert.equal(primaryPriceListToken(env), PRIMARY);
});

test("an invalid, empty, or missing token is denied", () => {
  const env = { PRICE_LIST_TOKEN: PRIMARY, PRICE_LIST_TOKEN_PREVIOUS: PREVIOUS };
  assert.equal(priceListTokenAccepted(OTHER, env), false);
  assert.equal(priceListTokenAccepted("", env), false);
  assert.equal(priceListTokenAccepted("   ", env), false);
  assert.equal(priceListTokenAccepted(null, env), false);
  assert.equal(priceListTokenAccepted(undefined, env), false);
  assert.equal(priceListTokenAccepted(PRIMARY.slice(0, 8), env), false);
});

test("missing or short env config fails closed", () => {
  assert.equal(priceListTokenAccepted(PRIMARY, {}), false);
  assert.equal(priceListTokenAccepted(PRIMARY, { PRICE_LIST_TOKEN: "" }), false);
  assert.equal(priceListTokenAccepted(PRIMARY, { PRICE_LIST_TOKEN: "   " }), false);
  assert.equal(priceListTokenAccepted(PRIMARY, { PRICE_LIST_TOKEN: "too-short" }), false);
  assert.equal(priceListTokenAccepted(PREVIOUS, { PRICE_LIST_TOKEN_PREVIOUS: PREVIOUS }), false);
  assert.deepEqual(configuredPriceListTokens({}), []);
  assert.equal(primaryPriceListToken({ PRICE_LIST_TOKEN: "short" }), null);
  assert.equal(currentPriceListUrl({}), null);
});

test("token comparison uses timingSafeEqual and does not throw on length mismatch", () => {
  const source = readFileSync(new URL("../src/lib/platform/service-catalogue/price-list-token.ts", import.meta.url), "utf8");
  assert.match(source, /timingSafeEqual/);
  assert.match(source, /createHash\("sha256"\)/);
  assert.equal(priceListTokensEqual(PRIMARY, PRIMARY), true);
  assert.equal(priceListTokensEqual(PRIMARY, PREVIOUS), false);
  assert.equal(priceListTokensEqual("short", PRIMARY), false);
  assert.equal(priceListTokensEqual(PRIMARY, `${PRIMARY}-extra`), false);
  assert.equal(priceListTokenAccepted("x", { PRICE_LIST_TOKEN: PRIMARY }), false);
});

test("the tokenized URL builder uses the primary token and stays ready for QR codes", () => {
  assert.equal(PRICE_LIST_TOKEN_ENV, "PRICE_LIST_TOKEN");
  assert.equal(PRICE_LIST_TOKEN_PREVIOUS_ENV, "PRICE_LIST_TOKEN_PREVIOUS");
  assert.equal(PRICE_LIST_PREVIOUS_TOKENS_ENV, "PRICE_LIST_PREVIOUS_TOKENS");
  assert.equal(PRICE_LIST_PATH_PREFIX, "/price-list");
  assert.equal(priceListPath(PRIMARY), `/price-list/${PRIMARY}`);
  assert.equal(priceListUrl(PRIMARY), `https://www.orosvc.com/price-list/${PRIMARY}`);
  assert.equal(
    currentPriceListUrl({ PRICE_LIST_TOKEN: PRIMARY, PRICE_LIST_TOKEN_PREVIOUS: PREVIOUS }),
    `https://www.orosvc.com/price-list/${PRIMARY}`,
  );
  assert.equal(
    currentPriceListUrl({ PRICE_LIST_TOKEN: PRIMARY }, "https://preview.example/"),
    `https://preview.example/price-list/${PRIMARY}`,
  );
  assert.equal(priceListPath("token with space"), "/price-list/token%20with%20space");
  const built = currentPriceListUrl({ PRICE_LIST_TOKEN: PRIMARY, PRICE_LIST_TOKEN_PREVIOUS: PREVIOUS }) ?? "";
  assert.equal(built.includes(PREVIOUS), false);
});

test("comma-separated previous tokens are accepted and duplicates of the primary are ignored", () => {
  const third = "price-list-token-older-003";
  const env = {
    PRICE_LIST_TOKEN: PRIMARY,
    PRICE_LIST_TOKEN_PREVIOUS: ` ${PREVIOUS}, ${PRIMARY}, ${third}, short `,
  };
  assert.deepEqual(configuredPriceListTokens(env), [PRIMARY, PREVIOUS, third]);
  assert.equal(priceListTokenAccepted(third, env), true);
  assert.equal(priceListTokenAccepted("short", env), false);
});
