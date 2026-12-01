import { connection } from "next/server";
import { recordPublicFeedback } from "@/lib/platform/feedback/live";
import { feedbackSecret, readFeedbackToken } from "@/lib/platform/feedback/token";

export async function POST(request: Request) {
  await connection();
  const body = (await request.json().catch(() => null)) as { token?: unknown; stars?: unknown; comment?: unknown } | null;
  const token = typeof body?.token === "string" ? body.token : "";
  const parsed = readFeedbackToken(token, feedbackSecret());
  if (!parsed) return Response.json({ ok: false, message: "This link is not valid." }, { status: 400 });
  const stars = Number(body?.stars);
  const comment = typeof body?.comment === "string" ? body.comment : "";
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
    return Response.json({ ok: false, message: "Tap a star from 1 to 5." }, { status: 400 });
  }
  const saved = await recordPublicFeedback({
    id: crypto.randomUUID(),
    jobId: parsed.jobId,
    business: parsed.business,
    stars,
    comment,
    address: parsed.address,
    token,
  });
  if (!saved.ok) return Response.json({ ok: false, message: saved.message }, { status: 503 });
  return Response.json({ ok: true });
}
