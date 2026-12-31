import { connection } from "next/server";
import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import { melbourneToday } from "@/lib/appointments";
import type { Query } from "@/lib/jobs/queries";
import { readNotionBoard } from "@/lib/platform-jobs/read";
import { assertShadowBranch, platformDatabaseDecision } from "@/lib/platform/automations/types";
import { importUneditedJobs, loadEditedJobs } from "@/lib/platform/jobs/shadow-record";
import { applyPlatformMigrations } from "@/lib/platform/parallel/migrate";
import { importWindow, melbourneHour, parallelSummary, scheduleCopyCheck } from "@/lib/platform/parallel/report";
import { recentInvoiceNote } from "@/lib/platform/invoices/recent-live";
import { postTelegram } from "@/lib/job-status/chase";
import { runReminderCheck } from "@/lib/job-status/reminders";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { nagFollowAlerts } from "@/lib/platform/feedback/telegram-live";

export const maxDuration = 60;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export async function GET(request: Request): Promise<Response> {
  await connection();
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (secret.length < 16 || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return json({ ok: false, message: "That cron secret was not accepted." }, 401);
  }
  // Once Neon is authoritative the old scheduled entry is retired, not an alias
  // that could repeat alerts. The guarded feedback-only chase cron replaces it.
  if (neonOnlyOn()) return json({ ok: false, retired: true, message: "Parallel import is retired in Neon-only mode. No data or reminders were changed." }, 410);
  const url = new URL(request.url);
  const report = url.searchParams.get("report") === "1";
  const hour = melbourneHour();
  if (!importWindow(hour)) return json({ ok: true, skipped: true });
  const database = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (platformDatabaseDecision(database) !== "check") return json({ ok: false, message: "The test database is not connected." }, 503);
  try {
    const sql = neon(databaseConnectionString(database));
    const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
    const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
    const branch = found[0]?.branch ?? "";
    assertShadowBranch(branch);
    await applyPlatformMigrations(query, branch);
    const token = process.env.NOTION_TOKEN?.trim() ?? "";
    const board = token && !neonOnlyOn() ? await readNotionBoard(token, melbourneToday()).catch(()=>({status:"unconfigured" as const})) : { status: "unconfigured" as const };
    const jobs = board.status === "ready" ? board.read.jobs : [];
    const imported = await importUneditedJobs(jobs, query, branch);
    // Reminders are independent of the paused shadow importer.
    if (!imported.ok) console.info("Paused import unavailable; independent reminders remain enabled.");
    try {
      await nagFollowAlerts(query, branch);
    } catch {
      console.info("Telegram nag did not finish.");
    }
    try {
      await runReminderCheck({
        env: process.env,
        query,
        send: (method, body) => postTelegram(process.env.TELEGRAM_BOT_TOKEN ?? "", method, body, fetch),
      });
    } catch {
      // A chase reminder must not fail the import.
    }
    if (report) {
      const edited = await loadEditedJobs(query);
      const invoices = neonOnlyOn() ? {headline:"Notion historical comparison retired in Neon-only mode.",lines:[]} : await recentInvoiceNote();
      const schedule = scheduleCopyCheck();
      const summary = parallelSummary({ imported: jobs.length, edited: edited.length, invoiceHeadline: invoices.headline, scheduleOk: schedule.ok });
      const detail = [invoices.headline, ...invoices.lines, schedule.ok ? "Schedule email text matches." : `Schedule email text differs: ${schedule.missing.join(", ")}`].join("\n");
      await query(
        `INSERT INTO platform.parallel_reports (id, kind, summary, detail) VALUES (gen_random_uuid()::text, 'daily', $1, $2)`,
        [summary, detail],
      );
      return json({ ok: true, summary });
    }
    return json({ ok: true, imported: jobs.length });
  } catch {
    return json({ ok: false, message: "The parallel import did not finish." }, 500);
  }
}
