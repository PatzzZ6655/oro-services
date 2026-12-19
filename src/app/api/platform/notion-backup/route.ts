import { connection } from "next/server";
import { runNotionBackup } from "@/lib/platform/cutover/backup";
import { openBackupQuery } from "@/lib/platform/cutover/outbox";
import { notionBackupOn } from "@/lib/platform/cutover/flags";

export const maxDuration = 30;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

/**
 * One-way Neon to Notion backup. Not a Vercel cron.
 * OpenClaw curls this with Authorization: Bearer $CRON_SECRET.
 * {"dry_run":true} lists the pending patches and does not write Notion.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (secret.length < 16 || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return json({ ok: false, message: "That cron secret was not accepted." }, 401);
  }
  const body = await request.json().catch(() => ({})) as { dry_run?: unknown; dryRun?: unknown };
  const dryRun = body.dry_run === true || body.dryRun === true;
  const query = await openBackupQuery();
  if (!query) return json({ ok: false, message: "The test database is not connected." }, 503);
  try {
    const result = await runNotionBackup({ query, dryRun: dryRun || !notionBackupOn(), env: process.env });
    return json({ ...result, backupEnabled: notionBackupOn() });
  } catch {
    return json({ ok: false, message: "The Notion backup did not finish. Neon writes were not changed." }, 500);
  }
}
