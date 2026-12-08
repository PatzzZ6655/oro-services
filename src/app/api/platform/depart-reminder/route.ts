import { connection } from "next/server";
import { postTelegram } from "@/lib/job-status/chase";
import { departReminderCron, runDepartReminders } from "@/lib/jobs-app/depart-reminder";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { assertShadowBranch } from "@/lib/platform/automations/types";

/**
 * Silent Depart reminder in the Jobs topic, about 15 minutes before a visit.
 * Not a Vercel cron. {"dry_run":true} lists the notes and does not post.
 * PLATFORM_NATIVE_DEPART_REMINDER must be 1 before a live post. Nothing is sent to a tenant.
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
  const opened = await openBillingQuery();
  if (!opened) return Response.json({ ok: false, message: "The test database is not connected.", cron: departReminderCron }, { status: 503 });
  try {
    assertShadowBranch(opened.branch);
    const env = process.env;
    const token = env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
    const chatId = env.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
    const summary = await runDepartReminders({
      query: opened.query,
      dryRun,
      env,
      send: async (alert) => {
        if (!token || !chatId) return false;
        return postTelegram(token, "sendMessage", {
          chat_id: chatId,
          text: alert.text,
          parse_mode: "HTML",
          disable_notification: true,
          disable_web_page_preview: true,
          reply_markup: { inline_keyboard: [[{ text: alert.button.text, url: alert.button.url }]] },
        }, fetch);
      },
    });
    return Response.json({ ...summary, cron: departReminderCron });
  } catch {
    return Response.json({ ok: false, message: "The depart reminder did not finish.", cron: departReminderCron }, { status: 500 });
  }
}
