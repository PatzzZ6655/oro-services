import { createHash, timingSafeEqual } from "node:crypto";
import { siteUrl } from "@/lib/content";

/** Public unlisted route. The token sits in the path so a QR scan opens the list directly. */
export const PRICE_LIST_PATH_PREFIX = "/price-list";

export const PRICE_LIST_TOKEN_ENV = "PRICE_LIST_TOKEN";
export const PRICE_LIST_TOKEN_PREVIOUS_ENV = "PRICE_LIST_TOKEN_PREVIOUS";
/** Alias accepted during rotation. Same grace-token list as PRICE_LIST_TOKEN_PREVIOUS. */
export const PRICE_LIST_PREVIOUS_TOKENS_ENV = "PRICE_LIST_PREVIOUS_TOKENS";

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

/**
 * Rotation / old-PDF access policy:
 * - New Tax Invoice QR codes always encode the active PRICE_LIST_TOKEN.
 * - During a rotation window, PRICE_LIST_TOKEN_PREVIOUS and
 *   PRICE_LIST_PREVIOUS_TOKENS may list grace tokens. Those grace tokens still
 *   open already-issued PDFs.
 * - A token that is neither the active primary nor a configured grace token is
 *   rejected immediately. There is no implicit grace period after a token is
 *   rotated out of both lists.
 * - Missing primary token disables the page even if grace tokens remain.
 */
export function configuredPriceListTokens(env: PriceListTokenEnv = process.env): string[] {
  const primary = usableToken(env.PRICE_LIST_TOKEN);
  if (!primary) return [];
  const tokens = [primary];
  const seen = new Set(tokens);
  for (const raw of [env.PRICE_LIST_TOKEN_PREVIOUS, env.PRICE_LIST_PREVIOUS_TOKENS]) {
    for (const token of previousTokens(raw)) {
      if (seen.has(token)) continue;
      seen.add(token);
      tokens.push(token);
    }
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

export type PriceListAccessDecision = {
  allowed: boolean;
  status: 200 | 401 | 403;
  reason: "ok" | "missing" | "invalid" | "unconfigured";
};

/**
 * Fail-closed HTTP mapping. Missing request token is 401. Invalid, rotated-out,
 * or unconfigured tokens are 403. The raw token is never included in the result.
 */
export function priceListAccessDecision(
  given: string | null | undefined,
  env: PriceListTokenEnv = process.env,
): PriceListAccessDecision {
  const request = (given ?? "").trim();
  if (!request) return { allowed: false, status: 401, reason: "missing" };
  if (configuredPriceListTokens(env).length === 0) {
    return { allowed: false, status: 403, reason: "unconfigured" };
  }
  if (!priceListTokenAccepted(request, env)) {
    return { allowed: false, status: 403, reason: "invalid" };
  }
  return { allowed: true, status: 200, reason: "ok" };
}

const TOKEN_QUERY_PATTERN = /([?&]token=)[^&\s"'<>]*/gi;
const PRICE_LIST_PATH_TOKEN_PATTERN = /(\/price-list\/)[A-Za-z0-9_-]{16,128}/g;
const BASE64_BLOB_PATTERN = /(?:[A-Za-z0-9+/]{80,}={0,2})/g;

/** Redact Price List tokens, query tokens, and PDF/base64 bodies before log or persist. */
export function redactPriceListSecrets(value: string, env: PriceListTokenEnv = process.env): string {
  let text = value.replace(TOKEN_QUERY_PATTERN, "$1[redacted]").replace(PRICE_LIST_PATH_TOKEN_PATTERN, "$1[redacted]");
  for (const token of configuredPriceListTokens(env)) {
    if (token) text = text.split(token).join("[redacted]");
  }
  const primary = (env.PRICE_LIST_TOKEN ?? "").trim();
  if (primary.length >= 8) text = text.split(primary).join("[redacted]");
  return text.replace(BASE64_BLOB_PATTERN, "[redacted-bytes]");
}

export function redactPriceListUnknown(value: unknown, env: PriceListTokenEnv = process.env): unknown {
  if (typeof value === "string") return redactPriceListSecrets(value, env);
  if (Array.isArray(value)) return value.map((item) => redactPriceListUnknown(item, env));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (/token/i.test(key) || key === "contentBase64" || key === "pdfBytes" || key === "taxInvoicePdf" || key === "companionPdf") {
        out[key] = "[redacted]";
        continue;
      }
      out[key] = redactPriceListUnknown(item, env);
    }
    return out;
  }
  return value;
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
