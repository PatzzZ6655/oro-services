import { connection } from "next/server";

import { flushPmReviewEmails, openPmReviewQuery } from "@/lib/platform/pm-review/run";

/**
 * Flushes property-manager review emails queued until 07:30 Melbourne.
 * Not a Vercel cron. A VM can curl this with Authorization: Bearer $CRON_SECRET.
 * {"dry_run":true} lists the queue and does not send.
 * Suggested VM cron, not installed: 08:05 Australia/Melbourne, same slot as completion_flush.sh.
 * That one call also sends one reminder for a 0–5 alert that is still unhandled.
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
  const opened = await openPmReviewQuery();
  if ("refused" in opened) return Response.json({ ok: false, message: opened.refused }, { status: 503 });
  const flush = await flushPmReviewEmails({ dryRun, query: opened.query });
  return Response.json({ ok: true, ...flush });
}
