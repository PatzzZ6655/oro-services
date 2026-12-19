import { connection } from "next/server";
import { recordPublicFeedback } from "@/lib/platform/feedback/live";
import { staffBlocksRating, staffRateMessage } from "@/lib/platform/feedback/rate-guard";
import { feedbackSecret, readFeedbackToken } from "@/lib/platform/feedback/token";

export async function POST(request: Request) {
  await connection();
  if (await staffBlocksRating(request)) return Response.json({ ok: false, message: staffRateMessage }, { status: 403 });
  const body = (await request.json().catch(() => null)) as { token?: unknown; score?: unknown; comment?: unknown } | null;
  const token = typeof body?.token === "string" ? body.token : "";
  const parsed = readFeedbackToken(token, feedbackSecret());
  if (!parsed) return Response.json({ ok: false, message: "This link is not valid." }, { status: 400 });
  const score = Number(body?.score);
  const comment = typeof body?.comment === "string" ? body.comment : "";
  if (!Number.isInteger(score) || score < 0 || score > 10) {
    return Response.json({ ok: false, message: "Tap a score from 0 to 10." }, { status: 400 });
  }
  const saved = await recordPublicFeedback({
    id: crypto.randomUUID(),
    jobId: parsed.jobId,
    business: parsed.business,
    score,
    comment,
    address: parsed.address,
    token,
  });
  if (!saved.ok) return Response.json({ ok: false, message: saved.message }, { status: 503 });
  return Response.json({ ok: true, already: saved.already });
}
