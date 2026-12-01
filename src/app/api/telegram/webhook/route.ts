import { connection } from "next/server";
import { siteUrl } from "@/lib/content";
import { applyChaseCallback, chaseEnabled, postTelegram, webhookAuthorized } from "@/lib/job-status/chase";
import { loadChase, openChaseQuery } from "@/lib/job-status/chase-store";
import { resumeWorkStatus } from "@/lib/job-status/keys";
import { applyKeyCallback, applyOkCallback, applyWaitCallback, callbackFamily } from "@/lib/job-status/telegram-dispatch";

function callbackData(update: unknown): string {
  if (!update || typeof update !== "object") return "";
  const query = (update as { callback_query?: { data?: unknown } }).callback_query;
  return query && typeof query.data === "string" ? query.data : "";
}

/**
 * One webhook for every Telegram button.
 * Merge order: land PR #132 first if both edit this file, then keep this dispatcher.
 * ok. resolves a follow-up flag. cb./cn. are the tenant chase. kc./kl./ky./kn./kt. are keys.
 * kw. pauses. kr. resumes.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET ?? "";
  if (!webhookAuthorized(request.headers.get("x-telegram-bot-api-secret-token"), secret)) {
    return Response.json({ ok: false }, { status: 401 });
  }
  const update = await request.json().catch(() => null);
  if (!chaseEnabled(process.env)) return Response.json({ ok: true, skipped: true });
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chatId = process.env.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
  const send = (method: string, body: Record<string, unknown>) => postTelegram(token, method, body, fetch);
  try {
    const opened = await openChaseQuery();
    if ("note" in opened) return Response.json({ ok: false }, { status: 503 });
    const family = callbackFamily(callbackData(update));
    const query = opened.query;
    if (family === "ok") {
      const reason = await applyOkCallback({
        update,
        secret,
        expectedChatId: chatId,
        lookup: async (id) => {
          const found = await query<{ job_id: string }>(`SELECT job_id FROM platform.telegram_callbacks WHERE id = $1`, [id]);
          return found[0]?.job_id ?? null;
        },
        clearFlag: async (jobId) => {
          await query(`UPDATE platform.jobs SET needs_follow_up = false WHERE notion_id = $1`, [jobId]);
        },
        send,
      });
      return Response.json({ ok: reason !== "chat", reason });
    }
    if (family === "wait") {
      const reason = await applyWaitCallback({
        update,
        secret,
        expectedChatId: chatId,
        origin: siteUrl,
        lookup: async (id) => {
          const found = await query<{ job_id: string; business: string | null; status_raw: string | null }>(
            `SELECT c.job_id, COALESCE(NULLIF(c.business, ''), j.business, 'emoro') AS business, j.status_raw
             FROM platform.tenant_chases c
             LEFT JOIN platform.jobs j ON j.notion_id = c.job_id
             WHERE c.id = $1`,
            [id],
          );
          const row = found[0];
          if (!row) return null;
          return { jobId: row.job_id, business: row.business ?? "emoro", statusNow: row.status_raw ?? "" };
        },
        pause: async (jobId, chaseId, status, statusNow) => {
          await query(
            `UPDATE platform.jobs
             SET reminder_paused_at = now(), reminder_pause_status = $2, reminder_status_at_pause = $3, reminder_chase_id = $4,
                 waiting_follow_date = '', waiting_follow_time = '', waiting_reminded_at = NULL
             WHERE notion_id = $1`,
            [jobId, status, statusNow, chaseId],
          );
          await query(`UPDATE platform.tenant_chases SET intended_status = $2 WHERE id = $1`, [chaseId, status]);
        },
        resume: async (jobId, chaseId, status) => {
          await query(
            `UPDATE platform.jobs
             SET reminder_paused_at = NULL, reminder_pause_status = '', reminder_status_at_pause = '', reminder_chase_id = '',
                 waiting_follow_date = '', waiting_follow_time = '', waiting_reminded_at = NULL, waiting_calendar_plan = ''
             WHERE notion_id = $1`,
            [jobId],
          );
          await query(`UPDATE platform.tenant_chases SET intended_status = $2 WHERE id = $1`, [chaseId, status || resumeWorkStatus]);
        },
        send,
      });
      return Response.json({ ok: reason !== "chat", reason });
    }
    if (family === "key") {
      const reason = await applyKeyCallback({
        update,
        secret,
        expectedChatId: chatId,
        origin: siteUrl,
        lookup: async (id) => {
          const found = await query<{ job_id: string; flow: string | null; address: string | null }>(
            `SELECT job_id, flow, address FROM platform.tenant_chases WHERE id = $1`,
            [id],
          );
          const row = found[0];
          if (!row) return null;
          return { jobId: row.job_id, flow: row.flow ?? "", address: row.address ?? "" };
        },
        saveStatus: async (id, status, stop) => {
          await query(
            `UPDATE platform.tenant_chases SET intended_status = $2, stopped_at = CASE WHEN $3 THEN now() ELSE stopped_at END WHERE id = $1`,
            [id, status, stop],
          );
        },
        send,
      });
      return Response.json({ ok: reason !== "chat", reason });
    }
    const reason = await applyChaseCallback({
      update,
      secret,
      expectedChatId: chatId,
      origin: siteUrl,
      lookup: (id) => loadChase(query, id),
      send,
    });
    return Response.json({ ok: reason !== "chat", reason });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
