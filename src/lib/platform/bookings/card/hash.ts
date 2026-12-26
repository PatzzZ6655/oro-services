import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function hmacSha256Hex(secret: string, value: string): string {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

/** Constant-time compare of two hex digests. Different lengths fail closed. */
export function hexDigestsEqual(given: string, expected: string): boolean {
  const left = given.trim().toLowerCase();
  const right = expected.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(left) || !/^[0-9a-f]+$/.test(right)) return false;
  if (left.length === 0 || left.length !== right.length || left.length % 2 !== 0) return false;
  try {
    return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
  } catch {
    return false;
  }
}

export function hashBookingIp(ip: string, secret: string): string {
  const trimmed = ip.trim();
  if (!trimmed || !secret) return "";
  return hmacSha256Hex(secret, `booking-ip:${trimmed}`);
}

export function bookingCardSecret(env: NodeJS.ProcessEnv = process.env): string {
  const dedicated = (env.BOOKING_CARD_SECRET ?? "").trim();
  if (dedicated.length >= 16) return dedicated;
  const jobs = (env.JOBS_SESSION_SECRET ?? "").trim();
  if (jobs.length >= 16) return jobs;
  const internal = (env.INTERNAL_SESSION_SECRET ?? "").trim();
  if (internal.length >= 16) return internal;
  return "";
}
