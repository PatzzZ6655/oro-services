import { connection } from "next/server";

import { pollIntroBounces } from "@/lib/platform/intro/bounce-run";

/**
 * Marks permanent intro bounces and alerts the Jobs Telegram topic.
 * Not a Vercel cron. OpenClaw curls this with Authorization: Bearer $CRON_SECRET.
 * {"dry_run":true} lists matches and does not write or alert.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (secret.length < 16 || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ ok: false, message: "That cron secret was not accepted." }, { status: 401 });
  }
  const url = new URL(request.url);
  const body = (await request.json().catch(() => ({}))) as { dry_run?: unknown };
  const dryRun = body.dry_run === true || url.searchParams.get("dry_run") === "1";
  const result = await pollIntroBounces({ dryRun });
  if (!result.ok) return Response.json({ ok: false, message: result.message }, { status: 503 });
  return Response.json({ ok: true, ...result.poll });
}
