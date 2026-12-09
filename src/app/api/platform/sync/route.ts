import { connection } from "next/server";
import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { platformDatabaseDecision } from "@/lib/platform/automations/types";
import { melbourneHour, syncAllowed } from "@/lib/platform/parallel/report";
import { reconcileRealCalendars } from "@/lib/platform/calendar/reconcile";
import { runCopySync } from "@/lib/platform/sync/copy";

export const maxDuration = 10;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

/** The openclaw VM calls this every 15 minutes. It does not send mail or texts. */
export async function POST(request: Request): Promise<Response> {
  await connection();
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (secret.length < 16 || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return json({ ok: false, message: "That cron secret was not accepted." }, 401);
  }
  const text = await request.text();
  let dryRun = false;
  if (text.trim()) {
    try {
      const body = JSON.parse(text) as { dry_run?: unknown; dryRun?: unknown };
      dryRun = body.dry_run === true || body.dryRun === true;
    } catch {
      return json({ ok: false, message: "That request was not valid." }, 400);
    }
  }
  if (!syncAllowed(dryRun, melbourneHour())) return json({ ok: true, skipped: true, dryRun, wrote: false });
  const database = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (platformDatabaseDecision(database) !== "check") return json({ ok: false, message: "The test database is not connected." }, 503);
  try {
    const sql = neon(databaseConnectionString(database));
    const query: Query = async (statement, params = []) => (await sql.query(statement, params)) as never[];
    const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
    const branch = found[0]?.branch ?? "";
    const token = process.env.NOTION_TOKEN?.trim() ?? "";
    const result = await runCopySync({ dryRun, branch, query, fetchImpl: fetch, token, hour: melbourneHour() });
    if (result.status !== 200 || !("ok" in result.body) || result.body.ok !== true || result.body.skipped) return json(result.body, result.status);
    const calendar = await reconcileRealCalendars({ dryRun, branch, query, env: process.env, fetchImpl: fetch }).catch(() => null);
    return json({ ...result.body, calendar });
  } catch {
    return json({ ok: false, message: "The copy sync did not finish. Nothing was sent." }, 500);
  }
}
