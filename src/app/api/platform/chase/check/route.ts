import { connection } from "next/server";
import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { assertShadowBranch, platformDatabaseDecision } from "@/lib/platform/automations/types";
import { applyPlatformMigrations } from "@/lib/platform/parallel/migrate";
import { postTelegram } from "@/lib/job-status/chase";
import { ensurePatAlertSeed, previewPatAlerts } from "@/lib/job-status/pat-alerts";
import { proposedHourlyChaseCron } from "@/lib/job-status/keys";
import { runReminderCheck } from "@/lib/job-status/reminders";

/**
 * Idempotent reminder check. The daily import calls the same function.
 * Vercel Hobby cannot run this hourly. OpenClaw can curl it instead:
 * TZ=Australia/Melbourne cron '0 * * * *' with Authorization: Bearer $CRON_SECRET.
 * A night call is safe. Normal chase, keys, and opportunities still wait for 08:00–20:59.
 * An emergency chase can send after its 2 hours, including at night.
 * ?dryRun=1 lists real jobs and does not send or seed.
 * PAT_ALERTS_REAL_JOBS=1 lets the Telegram chase include real jobs. Customer messages stay test-only.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (secret.length < 16 || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ ok: false, message: "That cron secret was not accepted." }, { status: 401 });
  }
  const database = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (platformDatabaseDecision(database) !== "check") {
    return Response.json({ ok: false, message: "The test database is not connected.", hourlyNotEnabled: proposedHourlyChaseCron }, { status: 503 });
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
      return Response.json({ ok: true, dryRun: true, ...preview, hourlyNotEnabled: proposedHourlyChaseCron });
    }
    const patAlertSeed = await ensurePatAlertSeed({ env: process.env, query });
    const result = await runReminderCheck({
      env: process.env,
      query,
      send: (method, body) => postTelegram(process.env.TELEGRAM_BOT_TOKEN ?? "", method, body, fetch),
    });
    return Response.json({ ok: true, ...result, patAlertSeed, hourlyNotEnabled: proposedHourlyChaseCron });
  } catch {
    return Response.json({ ok: false, message: "The reminder check did not finish.", hourlyNotEnabled: proposedHourlyChaseCron }, { status: 500 });
  }
}
