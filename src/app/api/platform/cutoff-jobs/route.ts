import { connection } from "next/server";
import { loadOpenClawJobs } from "@/lib/platform/cutover/openclaw-jobs";

export const maxDuration = 30;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

/**
 * Read-only job list for OpenClaw.
 * Jobs created after 7 December 2026 in Melbourne, and native own-database jobs, come from the own database when PLATFORM_NEON_PRIMARY=1.
 * Older jobs stay on Notion. This route writes nothing and sends nothing.
 * OpenClaw curls it with Authorization: Bearer $CRON_SECRET.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (secret.length < 16 || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return json({ ok: false, message: "That cron secret was not accepted." }, 401);
  }
  const listed = await loadOpenClawJobs();
  if (!listed.ok) return json({ ok: false, message: listed.message }, listed.status);
  return json({
    ok: true,
    cutoff: "2026-12-07",
    timezone: "Australia/Melbourne",
    jobs: listed.jobs,
    ...(listed.authoritySnapshot?{authoritySnapshot:listed.authoritySnapshot}:{}),
  });
}
