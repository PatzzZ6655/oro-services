import {openN2AutomationGuard} from "@/lib/platform/cutover/n2-automation";
import { connection } from "next/server";
import { siteUrl } from "@/lib/content";
import { applyReply } from "@/lib/job-status/booking-apply";
import { notionStatusBody, planStatusEdit } from "@/lib/job-status/edit";
import { applyChaseCallback, chaseEnabled, postTelegram } from "@/lib/job-status/chase";
import { loadChase, openChaseQuery } from "@/lib/job-status/chase-store";
import { resumeWorkStatus } from "@/lib/job-status/keys";
import { applyOpportunityCallback } from "@/lib/job-status/opportunity-remind";
import { applyHandledCallback, applyKeyCallback, applyWaitCallback, callbackFamily, stampHandledMessage } from "@/lib/job-status/telegram-dispatch";
import { receiveTelegramUpdate, webhookHeaderOk } from "@/lib/platform/feedback/telegram-live";
import { markLowScoreHandled,lowScoreHandledAllowed } from "@/lib/platform/pm-review/run";

function callbackData(update: unknown): string {
  if (!update || typeof update !== "object") return "";
  const query = (update as { callback_query?: { data?: unknown } }).callback_query;
  return query && typeof query.data === "string" ? query.data : "";
}

/**
 * One webhook. ok. is the 1–2 star follow-up button from the feedback work.
 * cn. is no reply, cr. is replied with no time, cb. opens Schedule. kc./kl./ky./kn./kt. are keys. kw./kr. wait and resume.
 * hd. marks a message handled. It does not need a database row.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();
  if (!webhookHeaderOk(request.headers.get("x-telegram-bot-api-secret-token"))) {
    return Response.json({ ok: false }, { status: 401 });
  }
  const update = await request.json().catch(() => null);
  const family = callbackFamily(callbackData(update));
  if (family === "handled") {
    if(!(await lowScoreHandledAllowed(callbackData(update)).catch(()=>false)))return Response.json({ok:false,reason:"authority_review"},{status:409});
    const token = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
    const chatId = process.env.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
    const send = (method: string, body: Record<string, unknown>) => postTelegram(token, method, body, fetch);
    const reason = await applyHandledCallback({ update, expectedChatId: chatId, send });
    if (reason === "handled") await markLowScoreHandled(callbackData(update)).catch(() => undefined);
    return Response.json({ ok: reason !== "chat", reason });
  }
  if (family === "ok" || family === "unknown") {
    const result = await receiveTelegramUpdate(update);
    const unavailable = result.reason.includes("database") || result.reason.includes("Refusing") || result.reason.includes("not connected");
    return Response.json({ ok: result.ok }, { status: unavailable ? 503 : 200 });
  }
  if (family === "opportunity") {
    if (!chaseEnabled(process.env)) return Response.json({ ok: true, skipped: true });
    const token = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
    const chatId = process.env.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET ?? "";
    const send = (method: string, body: Record<string, unknown>) => postTelegram(token, method, body, fetch);
    const reason = await applyOpportunityCallback({ update, secret, expectedChatId: chatId, send });
    return Response.json({ ok: reason !== "chat", reason });
  }
  if (!chaseEnabled(process.env)) return Response.json({ ok: true, skipped: true });
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chatId = process.env.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET ?? "";
  const send = (method: string, body: Record<string, unknown>) => postTelegram(token, method, body, fetch);
  try {
    const opened = await openChaseQuery();
    if ("note" in opened) return Response.json({ ok: false }, { status: 503 });
    const query = opened.query;
    // The signed callback helpers validate chat and signature before lookup.
    // Once a job is held, retain a deduplicated review event before replying
    // retryable failure; do not return a misleading 200/unknown to Telegram.
    const authorityGuard=await openN2AutomationGuard(query,process.env,false,true);
    const heldCallback=async(jobId:string)=>{
      if(!authorityGuard)return;
      const callbackId=(update as {callback_query?:{id?:unknown}}|null)?.callback_query?.id;
      if(typeof callbackId!=="string"||!callbackId.trim())throw Error("N2 callback identity unavailable");
      const eventIdentity=JSON.stringify(["telegram-callback",family,callbackId,callbackData(update)]);
      if(await authorityGuard(jobId,{flow:family==="key"?"keys":"chase",eventIdentity}))throw Error("N2 callback held for explicit review");
    };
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
          await heldCallback(row.job_id);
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
      if (reason === "resumed") await stampHandledMessage({ update, expectedChatId: chatId, send });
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
          await heldCallback(row.job_id);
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
      if (reason === "collected") await stampHandledMessage({ update, expectedChatId: chatId, send });
      return Response.json({ ok: reason !== "chat", reason });
    }
    const reason = await applyChaseCallback({
      update,
      secret,
      expectedChatId: chatId,
      origin: siteUrl,
      lookup: async (id) => {const chase=await loadChase(query,id);if(!chase)return null;await heldCallback(chase.jobId);return chase},
      send,
      onReplied: async (chase) => {
        const found = await query<{ status: string | null; business: string | null }>(
          `SELECT status, business FROM platform.jobs WHERE notion_id = $1`,
          [chase.jobId],
        );
        const company = found[0]?.business === "emporo" ? "emporo" : "emoro";
        const saved = await applyReply({ query, jobId: chase.jobId, business: company, phone: chase.phone, currentStatus: found[0]?.status ?? chase.statusSnapshot });
        if (!saved.ok || !saved.status) return;
        const planned = planStatusEdit({ business: company, jobId: chase.jobId, from: "", to: saved.status, phone: chase.phone });
        const token = process.env.NOTION_TOKEN?.trim() ?? "";
        if (!planned.ok) return;
        const { writeOwnedJobPatch } = await import("@/lib/platform/cutover/owned");
        const body = notionStatusBody(planned.label);
        await writeOwnedJobPatch({
          jobId: planned.pageId,
          properties: body.properties,
          notionPatch: async () => {
            if (!token) return false;
            const response = await fetch(`https://api.notion.com/v1/pages/${planned.pageId}`, {
              method: "PATCH",
              headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": "2025-09-03" },
              body: JSON.stringify(body),
              cache: "no-store",
            }).catch(() => null);
            return Boolean(response?.ok);
          },
        }).catch(() => false);
      },
      onBook: async (chase) => {
        await query(`UPDATE platform.tenant_chases SET stopped_at = now() WHERE job_id = $1 AND stopped_at IS NULL`, [chase.jobId]);
      },
    });
    if (reason === "replied") await stampHandledMessage({ update, expectedChatId: chatId, send });
    return Response.json({ ok: reason !== "chat", reason });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
