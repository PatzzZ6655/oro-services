import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { FeedbackBusiness } from "@/lib/platform/feedback/copy";

export type FeedbackToken = { jobId: string; business: FeedbackBusiness; address: string };

/** New rating links last 90 days. Older links without an expiry stay valid. */
export const feedbackTokenTtlSeconds = 90 * 24 * 60 * 60;

export function feedbackSecret(env: NodeJS.ProcessEnv = process.env): string {
  return (env.INTERNAL_SESSION_SECRET ?? env.FEEDBACK_LINK_SECRET ?? "").trim();
}

function payload(input: FeedbackToken, issued: number, expiry: number): string {
  return Buffer.from(JSON.stringify({
    j: input.jobId,
    b: input.business,
    a: input.address.slice(0, 160),
    t: issued,
    e: expiry,
  }), "utf8").toString("base64url");
}

export function signFeedbackToken(input: FeedbackToken, secret: string, nowMs = Date.now()): string {
  if (secret.trim().length < 16) return "";
  const issued = Math.floor(nowMs / 1000);
  const body = payload(input, issued, issued + feedbackTokenTtlSeconds);
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function readFeedbackToken(token: string, secret: string, nowMs = Date.now()): FeedbackToken | null {
  if (secret.trim().length < 16) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig || token.split(".").length !== 2) return null;
  const expected = createHmac("sha256", secret).update(body).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { j?: unknown; b?: unknown; a?: unknown; e?: unknown };
    if (parsed.b !== "emoro" && parsed.b !== "emporo") return null;
    if (typeof parsed.j !== "string" || !/^[\w-]{8,80}$/.test(parsed.j)) return null;
    if (typeof parsed.e === "number") {
      if (!Number.isInteger(parsed.e) || parsed.e <= Math.floor(nowMs / 1000)) return null;
    }
    const address = typeof parsed.a === "string" ? parsed.a.slice(0, 160) : "";
    return { jobId: parsed.j, business: parsed.b, address };
  } catch {
    return null;
  }
}

export function feedbackTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function plainFeedbackJobId(jobId: string): string {
  return jobId.replace(/-/g, "").toLowerCase();
}
