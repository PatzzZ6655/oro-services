import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { resolveFeedback } from "@/lib/platform/feedback/live";

export async function POST(request: Request) {
  await connection();
  const user = await currentUser();
  if (!user) return Response.json({ resolved: false, reason: "Sign in first." }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
  if (typeof body?.id !== "string" || !body.id.trim()) return Response.json({ resolved: false, reason: "Missing review." }, { status: 400 });
  return Response.json(await resolveFeedback(body.id.trim()));
}
