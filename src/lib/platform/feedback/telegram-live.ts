import "server-only";
import {openN2AutomationGuard,reportN2AutomationHolds,n2ObservationTime} from "@/lib/platform/cutover/n2-automation";
import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { productionBranchId, assertShadowBranch, testBranchId } from "@/lib/platform/automations/types";
import { siteUrl } from "@/lib/content";
import type { FeedbackBusiness } from "@/lib/platform/feedback/copy";
import { goodScoreAlert } from "@/lib/platform/pm-review/plan";
import { ensureFollowColumns, restoreFollowUp } from "@/lib/platform/feedback/job-status";
import { ensureFeedbackTable, resolveOpenFeedback } from "@/lib/platform/feedback/store";
import {
  alertCredentials,
  alertSkippedLog,
  alertText,
  alertsDisabledLog,
  alertsEnabled,
  nagWindow,
  melbourneHour,
  newCallbackId,
  applyResolveCallback,
  resolveKeyboard,
  shouldNag,
  webhookAuthorized,
  type AlertEnv,
} from "@/lib/platform/feedback/telegram";

type FetchLike = typeof fetch;

function env(): AlertEnv {
  return {
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    TELEGRAM_ALERT_CHAT_ID: process.env.TELEGRAM_ALERT_CHAT_ID,
    TELEGRAM_WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET,
    TELEGRAM_ALERTS_ENABLED: process.env.TELEGRAM_ALERTS_ENABLED,
    PLATFORM_AUTOMATION_LIVE: process.env.PLATFORM_AUTOMATION_LIVE,
  };
}

async function telegram(method: string, token: string, body: unknown, fetchImpl: FetchLike): Promise<boolean> {
  try {
    const response = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function sendFollowAlert(
  input: { jobId: string; business: FeedbackBusiness; address: string; stars: number; score?: number | null; comment: string; receivedAt: string; nag?: boolean },
  query: Query,
  branchId: string,
  fetchImpl: FetchLike = fetch,
): Promise<{ sent: boolean; reason: string }> {
  const current = env();
  if (!alertsEnabled(current)) {
    console.info(alertsDisabledLog);
    return { sent: false, reason: "disabled" };
  }
  const creds = alertCredentials(current);
  if (!creds) {
    console.info(alertSkippedLog);
    return { sent: false, reason: "unconfigured" };
  }
  const authorityGuard=await openN2AutomationGuard(query);
  if(await authorityGuard?.(input.jobId))return {sent:false,reason:"n2_authority_review"};
  const secret = current.TELEGRAM_WEBHOOK_SECRET?.trim() ?? "";
  await ensureFollowColumns(query);
  const id = newCallbackId();
  await query(`INSERT INTO platform.telegram_callbacks (id, job_id) VALUES ($1, $2)`, [id, input.jobId]);
  const text = alertText({ ...input, reviewUrl: `${siteUrl}/internal/platform/feedback` });
  const sent = await telegram("sendMessage", creds.token, {
    chat_id: creds.chatId,
    text,
    disable_web_page_preview: true,
    reply_markup: secret.length >= 16 ? resolveKeyboard(id, secret) : undefined,
  }, fetchImpl);
  if (!sent) {
    console.info("Telegram alert was not delivered.");
    return { sent: false, reason: "delivery" };
  }
  await query(`UPDATE platform.jobs SET follow_alert_at = now() WHERE notion_id = $1`, [input.jobId]);
  return { sent: true, reason: branchId ? "sent" : "sent" };
}

export async function sendGoodReviewAlert(
  input: { address: string; score: number; comment: string; work?: string },
  fetchImpl: FetchLike = fetch,
): Promise<{ sent: boolean; reason: string }> {
  const current = env();
  if (!alertsEnabled(current)) {
    console.info(alertsDisabledLog);
    return { sent: false, reason: "disabled" };
  }
  const creds = alertCredentials(current);
  if (!creds) {
    console.info(alertSkippedLog);
    return { sent: false, reason: "unconfigured" };
  }
  const sent = await telegram("sendMessage", creds.token, {
    chat_id: creds.chatId,
    text: goodScoreAlert(input),
    parse_mode: "HTML",
    disable_notification: true,
    disable_web_page_preview: true,
  }, fetchImpl);
  if (!sent) {
    console.info("Telegram alert was not delivered.");
    return { sent: false, reason: "delivery" };
  }
  return { sent: true, reason: "sent" };
}

export async function nagFollowAlerts(query: Query, branchId: string, now = new Date(), fetchImpl: FetchLike = fetch,fixtureHoldCapture=false): Promise<{ sent: number; reason: string;held?:number }> {
  if (!alertsEnabled(env())) return { sent: 0, reason: "disabled" };
  if (!nagWindow(melbourneHour(now))) return { sent: 0, reason: "quiet" };
  const authorityGuard=await openN2AutomationGuard(query,process.env,fixtureHoldCapture,true);
  await ensureFollowColumns(query);
  if (branchId === testBranchId) await ensureFeedbackTable(query);
  const rows = await query<{
    job_id: string;
    business: string;
    address: string | null;
    follow_alert_at: string | Date | null;
    stars: number | null;
    score?: number | null;
    comment: string | null;
    received_at: string | Date | null;
  }>(
    branchId === testBranchId
      ? `SELECT j.notion_id AS job_id, j.business, j.address, j.follow_alert_at, f.stars, f.score, f.comment, f.received_at
     FROM platform.jobs j
     LEFT JOIN platform.feedback f ON f.job_id = j.notion_id AND f.follow_state = 'open'
     WHERE j.needs_follow_up = true`
      : `SELECT j.notion_id AS job_id, j.business, j.address, j.follow_alert_at, f.stars, f.comment, f.received_at
     FROM platform.jobs j
     LEFT JOIN platform.feedback f ON f.job_id = j.notion_id AND f.follow_state = 'open'
     WHERE j.needs_follow_up = true`,
  );
  const seen = new Set<string>();
  let sent = 0,held=0;
  for (const row of rows) {
    if (seen.has(row.job_id)) continue;
    seen.add(row.job_id);
    if(await authorityGuard?.(row.job_id,{flow:"feedback",eventIdentity:JSON.stringify([row.job_id,n2ObservationTime(row.received_at),n2ObservationTime(row.follow_alert_at)])})){held++;continue}
    const last = row.follow_alert_at instanceof Date ? row.follow_alert_at.toISOString() : row.follow_alert_at;
    if (!shouldNag(last, now)) continue;
    const business: FeedbackBusiness = row.business === "emporo" ? "emporo" : "emoro";
    const result = await sendFollowAlert({
      jobId: row.job_id,
      business,
      address: row.address ?? "",
      stars: Number(row.stars) || 0,
      score: row.score == null ? null : Number(row.score),
      comment: row.comment ?? "",
      receivedAt: row.received_at instanceof Date ? row.received_at.toISOString() : row.received_at || now.toISOString(),
      nag: true,
    }, query, branchId, fetchImpl);
    if (result.sent) sent += 1;
  }
  return { sent, reason: "done",...reportN2AutomationHolds("feedback",held) };
}

export function webhookHeaderOk(header: string | null): boolean {
  return webhookAuthorized(header, env().TELEGRAM_WEBHOOK_SECRET ?? "");
}

async function open(): Promise<{ query: Query; branch: string } | { note: string }> {
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (!url) return { note: "The test database is not connected." };
  if (url.includes(productionBranchId)) return { note: "Refusing the production database." };
  const sql = neon(databaseConnectionString(url));
  const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
  const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
  const branch = found[0]?.branch ?? "";
  assertShadowBranch(branch);
  return { query, branch };
}

export async function receiveTelegramUpdate(update: unknown, fetchImpl: FetchLike = fetch): Promise<{ ok: boolean; reason: string }> {
  try {
    const opened = await open();
    if ("note" in opened) return { ok: false, reason: opened.note };
    return await handleTelegramUpdate(update, opened.query, opened.branch, fetchImpl);
  } catch {
    return { ok: false, reason: "The test database did not save this." };
  }
}

export async function handleTelegramUpdate(update: unknown, query: Query, branchId: string, fetchImpl: FetchLike = fetch): Promise<{ ok: boolean; reason: string }> {
  const current = env();
  const creds = alertCredentials(current);
  const authorityGuard=await openN2AutomationGuard(query);
  const reason = await applyResolveCallback({
    update,
    secret: current.TELEGRAM_WEBHOOK_SECRET ?? "",
    expectedChatId: creds?.chatId ?? "",
    lookup: async (id) => {
      const found = await query<{ job_id: string }>(`SELECT job_id FROM platform.telegram_callbacks WHERE id = $1`, [id]);
      const jobId=found[0]?.job_id??null;
      if(jobId&&await authorityGuard?.(jobId))return null;
      return jobId;
    },
    clear: async (jobId) => {
      await restoreFollowUp(jobId, query, branchId);
      await resolveOpenFeedback(jobId, query, branchId);
    },
    send: async (method, body) => {
      if (!creds) return;
      await telegram(method, creds.token, body, fetchImpl);
    },
  });
  return { ok: reason === "resolved" || reason === "ignored", reason };
}
