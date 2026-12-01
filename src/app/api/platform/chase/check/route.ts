import { connection } from "next/server";
import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { assertShadowBranch, platformDatabaseDecision } from "@/lib/platform/automations/types";
import { applyPlatformMigrations } from "@/lib/platform/parallel/migrate";
import { postTelegram } from "@/lib/job-status/chase";
import { proposedHourlyChaseCron } from "@/lib/job-status/keys";
import { runReminderCheck } from "@/lib/job-status/reminders";

/**
 * Idempotent reminder check. The daily import calls the same function.
 * An hourly cron is not enabled. Pat has not approved one.
 * If he does, and the plan allows more than one cron a day, add:
 * { "path": "/api/platform/chase/check", "schedule": "0 * * * *" }
 * Do not add that line to vercel.json until then. Hobby rejects a second cron.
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
    const result = await runReminderCheck({
      env: process.env,
      query,
      send: (method, body) => postTelegram(process.env.TELEGRAM_BOT_TOKEN ?? "", method, body, fetch),
    });
    return Response.json({ ok: true, ...result, hourlyNotEnabled: proposedHourlyChaseCron });
  } catch {
    return Response.json({ ok: false, message: "The reminder check did not finish.", hourlyNotEnabled: proposedHourlyChaseCron }, { status: 500 });
  }
}
