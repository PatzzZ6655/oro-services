import { randomBytes, randomInt } from "node:crypto";
import { hexDigestsEqual, hmacSha256Hex } from "@/lib/platform/quotes/online/hash";
import {
  QUOTE_OTP_DIGITS,
  QUOTE_OTP_MAX_ATTEMPTS,
  QUOTE_OTP_RESEND_COOLDOWN_MS,
  QUOTE_OTP_TTL_MS,
  type QuoteOtpChallenge,
} from "@/lib/platform/quotes/online/types";

export function mintQuoteOtpCode(): string {
  const max = 10 ** QUOTE_OTP_DIGITS;
  return String(randomInt(0, max)).padStart(QUOTE_OTP_DIGITS, "0");
}

export function hashQuoteOtp(code: string, secret: string, salt = randomBytes(16).toString("hex")): string {
  const digest = hmacSha256Hex(secret, `${salt}:${code.trim()}`);
  return `${salt}:${digest}`;
}

export function quoteOtpHashesEqual(givenHash: string, storedHash: string): boolean {
  const givenDigest = givenHash.includes(":") ? givenHash.slice(givenHash.indexOf(":") + 1) : givenHash;
  const storedDigest = storedHash.includes(":") ? storedHash.slice(storedHash.indexOf(":") + 1) : storedHash;
  return hexDigestsEqual(givenDigest, storedDigest);
}

export function verifyQuoteOtpCode(code: string, storedHash: string, secret: string): boolean {
  const trimmed = code.trim();
  if (!/^\d{6}$/.test(trimmed) || !secret || !storedHash.includes(":")) return false;
  const salt = storedHash.slice(0, storedHash.indexOf(":"));
  if (!salt) return false;
  return quoteOtpHashesEqual(hashQuoteOtp(trimmed, secret, salt), storedHash);
}

export function quoteOtpExpiresAt(now: Date, ttlMs = QUOTE_OTP_TTL_MS): Date {
  return new Date(now.getTime() + ttlMs);
}

export function quoteOtpExpired(challenge: Pick<QuoteOtpChallenge, "expiresAt" | "consumedAt">, now: Date): boolean {
  if (challenge.consumedAt) return true;
  const expires = Date.parse(challenge.expiresAt);
  return !Number.isFinite(expires) || expires <= now.getTime();
}

export function quoteOtpLocked(challenge: Pick<QuoteOtpChallenge, "attempts" | "maxAttempts">): boolean {
  return challenge.attempts >= challenge.maxAttempts;
}

export function quoteOtpResendBlocked(challenge: Pick<QuoteOtpChallenge, "lastSentAt"> | null, now: Date): boolean {
  if (!challenge) return false;
  const last = Date.parse(challenge.lastSentAt);
  if (!Number.isFinite(last)) return false;
  return now.getTime() - last < QUOTE_OTP_RESEND_COOLDOWN_MS;
}

export function nextQuoteOtpAttempts(challenge: QuoteOtpChallenge): number {
  return Math.min(challenge.maxAttempts || QUOTE_OTP_MAX_ATTEMPTS, challenge.attempts + 1);
}
