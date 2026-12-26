import { randomBytes } from "node:crypto";
import { hexDigestsEqual, sha256Hex } from "@/lib/platform/quotes/online/hash";
import { QUOTE_TOKEN_BYTES } from "@/lib/platform/quotes/online/types";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;
/** 32 bytes of entropy encode to 43 base64url characters. */
export const QUOTE_TOKEN_MIN_LENGTH = 43;
export const QUOTE_TOKEN_MAX_LENGTH = 128;

export function mintQuoteToken(bytes = QUOTE_TOKEN_BYTES): string {
  const size = Number.isInteger(bytes) && bytes >= QUOTE_TOKEN_BYTES ? bytes : QUOTE_TOKEN_BYTES;
  return randomBytes(size).toString("base64url");
}

export function hashQuoteToken(token: string): string {
  return sha256Hex(token);
}

export function isQuoteTokenShape(value: string): boolean {
  return (
    value.length >= QUOTE_TOKEN_MIN_LENGTH &&
    value.length <= QUOTE_TOKEN_MAX_LENGTH &&
    TOKEN_PATTERN.test(value)
  );
}

export function quoteTokenHashesEqual(givenHash: string, storedHash: string): boolean {
  return hexDigestsEqual(givenHash, storedHash);
}

/**
 * Fail-closed token parse. Missing, short, or malformed values never become a lookup key.
 * The returned hash is SHA-256 hex of the presented token.
 */
export function quoteTokenLookupHash(given: string | null | undefined): string | null {
  const token = (given ?? "").trim();
  if (!isQuoteTokenShape(token)) return null;
  return hashQuoteToken(token);
}
