import { connection } from "next/server";
import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { diffFailureText, listTodayDiffs } from "@/lib/jobs-app/today-diff";
import { assertShadowBranch, platformDatabaseDecision } from "@/lib/platform/automations/types";

export const maxDuration = 10;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

/** Reads the difference log. Creates the empty table if this is the first read. Nothing is sent. */
export async function GET(request: Request): Promise<Response> {
  await connection();
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (secret.length < 16 || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return json({ ok: false, message: "That cron secret was not accepted." }, 401);
  }
  const database = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (platformDatabaseDecision(database) !== "check") return json({ ok: false, message: "The test database is not connected." }, 503);
  const days = Number(new URL(request.url).searchParams.get("days") ?? "7");
  try {
    const sql = neon(databaseConnectionString(database));
    const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
    const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
    const branch = found[0]?.branch ?? "";
    assertShadowBranch(branch);
    const rows = await listTodayDiffs(query, Number.isFinite(days) ? days : 7);
    return json({ ok: true, days: Math.min(31, Math.max(1, Math.floor(days) || 7)), rows });
  } catch (error) {
    console.error(diffFailureText(error));
    return json({ ok: false, message: "The difference log could not be read." }, 503);
  }
}
