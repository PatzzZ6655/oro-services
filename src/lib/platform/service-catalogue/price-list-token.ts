import { createHash, timingSafeEqual } from "node:crypto";
import { siteUrl } from "@/lib/content";

/** Public unlisted route. The token sits in the path so a QR scan opens the list directly. */
export const PRICE_LIST_PATH_PREFIX = "/price-list";

export const PRICE_LIST_TOKEN_ENV = "PRICE_LIST_TOKEN";
export const PRICE_LIST_TOKEN_PREVIOUS_ENV = "PRICE_LIST_TOKEN_PREVIOUS";

/** Matches the minimum length used by other secrets in this repo. */
export const PRICE_LIST_TOKEN_MIN_LENGTH = 16;
export const PRICE_LIST_TOKEN_MAX_LENGTH = 128;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;

export type PriceListTokenEnv = {
  readonly [key: string]: string | undefined;
};

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Compare SHA-256 digests so tokens of different lengths still go through
 * timingSafeEqual, which otherwise throws when buffer lengths differ.
 */
export function priceListTokensEqual(given: string, expected: string): boolean {
  return timingSafeEqual(digest(given), digest(expected));
}

export function isPriceListTokenShape(value: string): boolean {
  return (
    value.length >= PRICE_LIST_TOKEN_MIN_LENGTH &&
    value.length <= PRICE_LIST_TOKEN_MAX_LENGTH &&
    TOKEN_PATTERN.test(value)
  );
}

function usableToken(value: string | undefined): string | null {
  const token = (value ?? "").trim();
  return isPriceListTokenShape(token) ? token : null;
}

function previousTokens(raw: string | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const part of raw.split(",")) {
    const token = usableToken(part);
    if (!token || seen.has(token)) continue;
    seen.add(token);
    tokens.push(token);
  }
  return tokens;
}

/** Primary token first, then any still-valid grace tokens. Empty when the page is disabled. */
export function configuredPriceListTokens(env: PriceListTokenEnv = process.env): string[] {
  const primary = usableToken(env.PRICE_LIST_TOKEN);
  if (!primary) return [];
  const tokens = [primary];
  for (const token of previousTokens(env.PRICE_LIST_TOKEN_PREVIOUS)) {
    if (token !== primary) tokens.push(token);
  }
  return tokens;
}

export function primaryPriceListToken(env: PriceListTokenEnv = process.env): string | null {
  return usableToken(env.PRICE_LIST_TOKEN);
}

/**
 * Fail-closed access check. Missing env, missing request token, or a mismatch
 * all deny. Every configured token is compared so rotation does not leak which
 * value matched.
 */
export function priceListTokenAccepted(
  given: string | null | undefined,
  env: PriceListTokenEnv = process.env,
): boolean {
  const configured = configuredPriceListTokens(env);
  if (configured.length === 0) return false;
  const request = (given ?? "").trim();
  if (!request) return false;

  let matched = false;
  for (const expected of configured) {
    if (priceListTokensEqual(request, expected)) matched = true;
  }
  return matched;
}

export function priceListPath(token: string): string {
  return `${PRICE_LIST_PATH_PREFIX}/${encodeURIComponent(token)}`;
}

export function priceListUrl(token: string, origin: string = siteUrl): string {
  return `${origin.replace(/\/$/, "")}${priceListPath(token)}`;
}

/** Tokenized URL for new Tax Invoice QR codes. Uses the primary token only. */
export function currentPriceListUrl(
  env: PriceListTokenEnv = process.env,
  origin: string = siteUrl,
): string | null {
  const token = primaryPriceListToken(env);
  if (!token) return null;
  return priceListUrl(token, origin);
}
