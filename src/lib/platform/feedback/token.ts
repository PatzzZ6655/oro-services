import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { FeedbackBusiness } from "@/lib/platform/feedback/copy";

export type FeedbackToken = { jobId: string; business: FeedbackBusiness; address: string };

export function feedbackSecret(env: NodeJS.ProcessEnv = process.env): string {
  return (env.INTERNAL_SESSION_SECRET ?? env.FEEDBACK_LINK_SECRET ?? "").trim();
}

function payload(input: FeedbackToken): string {
  return Buffer.from(JSON.stringify({ j: input.jobId, b: input.business, a: input.address.slice(0, 160) }), "utf8").toString("base64url");
}

export function signFeedbackToken(input: FeedbackToken, secret: string): string {
  if (secret.trim().length < 16) return "";
  const body = payload(input);
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function readFeedbackToken(token: string, secret: string): FeedbackToken | null {
  if (secret.trim().length < 16) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig || token.split(".").length !== 2) return null;
  const expected = createHmac("sha256", secret).update(body).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { j?: unknown; b?: unknown; a?: unknown };
    if (parsed.b !== "emoro" && parsed.b !== "emporo") return null;
    if (typeof parsed.j !== "string" || !/^[\w-]{8,80}$/.test(parsed.j)) return null;
    const address = typeof parsed.a === "string" ? parsed.a.slice(0, 160) : "";
    return { jobId: parsed.j, business: parsed.b, address };
  } catch {
    return null;
  }
}

export function feedbackTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
