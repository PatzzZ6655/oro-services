import { randomBytes } from "node:crypto";
import { hexDigestsEqual, sha256Hex } from "@/lib/platform/bookings/card/hash";
import { BOOKING_TOKEN_BYTES } from "@/lib/platform/bookings/card/types";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;
/** 32 bytes of entropy encode to 43 base64url characters. */
export const BOOKING_TOKEN_MIN_LENGTH = 43;
export const BOOKING_TOKEN_MAX_LENGTH = 128;

export function mintBookingToken(bytes = BOOKING_TOKEN_BYTES): string {
  const size = Number.isInteger(bytes) && bytes >= BOOKING_TOKEN_BYTES ? bytes : BOOKING_TOKEN_BYTES;
  return randomBytes(size).toString("base64url");
}

export function hashBookingToken(token: string): string {
  return sha256Hex(token);
}

export function isBookingTokenShape(value: string): boolean {
  return (
    value.length >= BOOKING_TOKEN_MIN_LENGTH &&
    value.length <= BOOKING_TOKEN_MAX_LENGTH &&
    TOKEN_PATTERN.test(value)
  );
}

export function bookingTokenHashesEqual(givenHash: string, storedHash: string): boolean {
  return hexDigestsEqual(givenHash, storedHash);
}

/**
 * Fail-closed token parse. Missing, short, or malformed values never become a lookup key.
 * The returned hash is SHA-256 hex of the presented token.
 */
export function bookingTokenLookupHash(given: string | null | undefined): string | null {
  const token = (given ?? "").trim();
  if (!isBookingTokenShape(token)) return null;
  return hashBookingToken(token);
}
