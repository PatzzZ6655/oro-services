import { connection } from "next/server";
import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { assertShadowBranch, platformDatabaseDecision } from "@/lib/platform/automations/types";
import { previewCalendarSync } from "@/lib/platform/calendar/claim";
import { calendarOAuthClient } from "@/lib/platform/calendar/write";
import { applyPlatformMigrations } from "@/lib/platform/parallel/migrate";

/**
 * Read-only preview of the next 14 days of real-job visits.
 * OpenClaw can curl /api/platform/calendar-sync?dryRun=1 with Authorization: Bearer $CRON_SECRET.
 * This route never creates, updates, or deletes a calendar event, and it sends nothing to a customer.
 * CALENDAR_SYNC_REAL_JOBS stays off until it is set. This preview does not change that.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (secret.length < 16 || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ ok: false, message: "That cron secret was not accepted." }, { status: 401 });
  }
  if (new URL(request.url).searchParams.get("dryRun") !== "1") {
    return Response.json({ ok: false, dryRun: true, written: false, message: "Pass dryRun=1. Nothing was written." }, { status: 400 });
  }
  const database = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (platformDatabaseDecision(database) !== "check") {
    return Response.json({ ok: false, dryRun: true, written: false, message: "The test database is not connected." }, { status: 503 });
  }
  try {
    const sql = neon(databaseConnectionString(database));
    const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
    const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
    const branch = found[0]?.branch ?? "";
    assertShadowBranch(branch);
    await applyPlatformMigrations(query, branch);
    const token = await calendarAccessToken(process.env, fetch);
    const preview = await previewCalendarSync({ query, env: process.env, fetchImpl: fetch, token });
    return Response.json({ ok: true, dryRun: true, ...preview });
  } catch {
    return Response.json({ ok: false, dryRun: true, written: false, message: "The calendar preview did not finish." }, { status: 500 });
  }
}

async function calendarAccessToken(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch): Promise<string> {
  const { clientId, clientSecret } = calendarOAuthClient(env);
  const refreshToken = env.GOOGLE_CALENDAR_REFRESH_TOKEN?.trim() ?? "";
  if (!clientId || !clientSecret || !refreshToken) return "";
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return "";
  const json = (await response.json()) as { access_token?: unknown };
  return typeof json.access_token === "string" ? json.access_token : "";
}
