import { connection } from "next/server";
import { loadJob } from "@/lib/jobs-app/job-record";
import { invoiceReminderCron, runInvoiceReminders } from "@/lib/platform/billing/invoice-reminder-run";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { assertShadowBranch } from "@/lib/platform/automations/types";
import { emailBodyHtml } from "@/lib/email-signature";
import { sendGmailMessage } from "@/lib/gmail";
import { runAftercareReminders } from "@/lib/platform/drive/aftercare-reminder";
import { melbourneIssueDate } from "@/lib/platform/billing/invoice-copy";

/**
 * Daily payment reminders. Final test invoices stay on the 45-day path. Stage 1 and Stage 2 use 14 days when PLATFORM_STAGE_REMINDERS is 1. Deposit is not reminded.
 * Not a Vercel cron. OpenClaw curls this with Authorization: Bearer $CRON_SECRET.
 * {"dry_run":true} lists what would be sent and does not send.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (secret.length < 16 || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ ok: false, message: "That cron secret was not accepted." }, { status: 401 });
  }
  const url = new URL(request.url);
  const body = await request.json().catch(() => ({})) as { dry_run?: unknown };
  const dryRun = body.dry_run === true || url.searchParams.get("dry_run") === "1";
  const opened = await openBillingQuery();
  const aftercare = await runAftercareReminders({
    env: process.env,
    today: melbourneIssueDate(new Date()),
    dryRun,
    query: opened?.query ?? null,
    fetchImpl: fetch,
  }).catch(() => ({ skipped: "failed", sent: 0, failed: 0, warranties: [] as { id: string; result: "sent" | "would send" | "skipped" | "failed"; reason?: string }[] }));
  if (!opened) return Response.json({ ok: false, message: "The invoice database is not connected.", cron: invoiceReminderCron, aftercare }, { status: 503 });
  try {
    assertShadowBranch(opened.branch);
    const summary = await runInvoiceReminders({
      query: opened.query,
      env: process.env,
      today: melbourneIssueDate(new Date()),
      dryRun,
      loadPm: async (business, jobId) => {
        const loaded = await loadJob(business, jobId).catch(() => null);
        return loaded && loaded.ok ? loaded.job.pmEmail : "";
      },
      send: (message) => sendGmailMessage({ to: message.to, cc: message.cc, bcc: message.bcc, subject: message.subject, text: message.text, html: emailBodyHtml(message.text, message.company), inReplyTo: message.inReplyTo, references: message.references }),
    });
    return Response.json({ ok: true, ...summary, aftercare, cron: invoiceReminderCron });
  } catch {
    return Response.json({ ok: false, message: "The invoice reminders did not finish.", cron: invoiceReminderCron }, { status: 500 });
  }
}
