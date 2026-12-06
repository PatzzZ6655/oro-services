import { connection } from "next/server";
import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { assertShadowBranch, platformDatabaseDecision } from "@/lib/platform/automations/types";
import { applyPlatformMigrations } from "@/lib/platform/parallel/migrate";
import { ensurePatAlertSeed, previewPatAlerts } from "@/lib/job-status/pat-alerts";
import { proposedPreVisitCron, runPreVisitAlerts, sendPreVisit } from "@/lib/job-status/pre-visit";

/**
 * One Telegram alert about an hour before each booked visit.
 * Vercel Hobby cannot run this every 15 minutes. OpenClaw curls /api/platform/visit-alert
 * with Authorization: Bearer $CRON_SECRET.
 * Calendar events are not changed. Nothing is sent to a customer.
 * ?dryRun=1 lists real jobs and does not send or seed.
 * PAT_ALERTS_REAL_JOBS=1 lets this Telegram alert include real jobs.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (secret.length < 16 || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ ok: false, message: "That cron secret was not accepted." }, { status: 401 });
  }
  const database = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (platformDatabaseDecision(database) !== "check") {
    return Response.json({ ok: false, message: "The test database is not connected.", cron: proposedPreVisitCron }, { status: 503 });
  }
  try {
    const sql = neon(databaseConnectionString(database));
    const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
    const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
    const branch = found[0]?.branch ?? "";
    assertShadowBranch(branch);
    await applyPlatformMigrations(query, branch);
    if (new URL(request.url).searchParams.get("dryRun") === "1") {
      const preview = await previewPatAlerts({ env: process.env, query });
      return Response.json({ ok: true, dryRun: true, ...preview, cron: proposedPreVisitCron });
    }
    const patAlertSeed = await ensurePatAlertSeed({ env: process.env, query });
    const result = await runPreVisitAlerts({
      env: process.env,
      query,
      send: (method, body) => sendPreVisit(process.env.TELEGRAM_BOT_TOKEN ?? "", method, body, fetch),
    });
    return Response.json({ ok: true, ...result, patAlertSeed, cron: proposedPreVisitCron });
  } catch {
    return Response.json({ ok: false, message: "The visit alert did not finish.", cron: proposedPreVisitCron }, { status: 500 });
  }
}
