import { connection } from "next/server";
import { postTelegram } from "@/lib/job-status/chase";
import { muteButton } from "@/lib/platform/aftercare/mute";
import { missedStepCron, runMissedSteps } from "@/lib/platform/aftercare/run";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { assertShadowBranch } from "@/lib/platform/automations/types";

/**
 * One silent Telegram note per stuck job, in the Jobs topic.
 * Not a Vercel cron. A VM curls this with Authorization: Bearer $CRON_SECRET.
 * {"dry_run":true} lists the alerts and does not post.
 * Nothing is emailed to a tenant or a property manager.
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
  if (!opened) return Response.json({ ok: false, message: "The test database is not connected.", cron: missedStepCron }, { status: 503 });
  try {
    assertShadowBranch(opened.branch);
    const env = process.env;
    const token = env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
    const chatId = env.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
    const summary = await runMissedSteps({
      query: opened.query,
      today: new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()),
      dryRun,
      env,
      send: async (alert) => {
        if (!token || !chatId) return false;
        const mute = muteButton(alert, env.TELEGRAM_WEBHOOK_SECRET ?? "");
        const row = [{ text: alert.button.text, url: alert.button.url }, ...(mute ? [mute] : [])];
        return postTelegram(token, "sendMessage", {
          chat_id: chatId,
          text: alert.text,
          parse_mode: "HTML",
          disable_notification: true,
          disable_web_page_preview: true,
          reply_markup: { inline_keyboard: [row] },
        }, fetch);
      },
    });
    return Response.json({ ...summary, cron: missedStepCron });
  } catch {
    return Response.json({ ok: false, message: "The missed-step check did not finish.", cron: missedStepCron }, { status: 500 });
  }
}
