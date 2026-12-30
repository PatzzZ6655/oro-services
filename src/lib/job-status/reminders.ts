import {openN2AutomationGuard,reportN2AutomationHolds,n2ObservationTime} from "@/lib/platform/cutover/n2-automation";
import type { Query } from "@/lib/jobs/queries";
import { chaseEnabled, chaseWindow, newChaseId, runChaseNag, signedCallback } from "@/lib/job-status/chase";
import { keyCheckKeyboard, keyCheckText, keyReminderDue, resumeKeyboard, shouldResume, vacantAskDue, vacantKeyboard, visitWhenLabel, returnPromptDue, waitingFollowUpDue, type KeyFlow } from "@/lib/job-status/keys";
import { sendOpportunityReminders } from "@/lib/job-status/opportunity-remind";
import { advanceApprovedQuotes } from "@/lib/job-status/quote-approved";
import { logSkippedNotTest, passesTestJobGate } from "@/lib/platform/test-job";
import { isMappedNativeCopy, loadNativeBackupPages } from "@/lib/platform/cutover/native-copy";
import { SQL_JOB_EXCLUDE_STAGE2C_J } from "@/lib/platform/invoices/synthetic-isolation";

function reminderAllowed(phone: string | readonly string[] | null | undefined, env: object): boolean {
  if (passesTestJobGate(phone, env)) return true;
  logSkippedNotTest();
  return false;
}

async function jobPhones(query: Query, jobId: string): Promise<string[]> {
  const rows = await query<{ phone: string | null }>(`SELECT phone FROM platform.job_tenants WHERE job_id = $1`, [jobId]).catch(() => []);
  return rows.map((row) => row.phone ?? "").filter(Boolean);
}

/**
 * One idempotent check for tenant chases, key pickup, and key return.
 * The daily import calls this. OpenClaw can also call it every hour.
 * Outside 08:00–20:59 only an emergency chase can send. Keys and a normal chase wait.
 */
export async function runReminderCheck(input: {
  env: NodeJS.ProcessEnv | { CHASE_REMINDERS_ENABLED?: string; TELEGRAM_ALERTS_ENABLED?: string; TELEGRAM_BOT_TOKEN?: string; TELEGRAM_ALERT_CHAT_ID?: string; TELEGRAM_WEBHOOK_SECRET?: string };
  now?: Date;
  fixtureHoldCapture?:boolean;
  query: Query;
  send: (method: string, body: Record<string, unknown>) => Promise<boolean>;
}): Promise<{ sent: number; reason: string; chase: number; keys: number; opportunities?: number; quoteApproved: number;held?:number }> {
  const authorityGuard=await openN2AutomationGuard(input.query,input.env,input.fixtureHoldCapture===true,true);
  const now = input.now ?? new Date();
  const envRecord = input.env as { NOTION_TOKEN?: string };
  const approved = await advanceApprovedQuotes({
    query: input.query,
    env: input.env,
    token: envRecord.NOTION_TOKEN,
    fixtureHoldCapture:input.fixtureHoldCapture,
  }).catch(e => {if(authorityGuard)throw e;return { advanced: [], repeated: 0, skipped: 0, notion: 0,held:0 }});
  const nag = await runChaseNag({ env: input.env, now, query: input.query, send: input.send,fixtureHoldCapture:input.fixtureHoldCapture });
  if (nag.reason !== "done") return { sent: nag.sent, reason: nag.reason, chase: nag.sent, keys: 0, quoteApproved: approved.advanced.length,...reportN2AutomationHolds("reminder-check",(nag.held??0)+(approved.held??0)) };
  if (!chaseEnabled(input.env) || !chaseWindow(now)) return { sent: nag.sent, reason: nag.reason, chase: nag.sent, keys: 0, quoteApproved: approved.advanced.length,...reportN2AutomationHolds("reminder-check",(nag.held??0)+(approved.held??0)) };
  const env = input.env as { TELEGRAM_ALERT_CHAT_ID?: string; TELEGRAM_WEBHOOK_SECRET?: string };
  const chatId = env.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
  const secret = env.TELEGRAM_WEBHOOK_SECRET?.trim() ?? "";
  let keys = 0,held=0;
  const isHeld=async(jobId:string|null,eventIdentity:string)=>{if(await authorityGuard?.(jobId,{flow:"keys",eventIdentity})){held++;return true}return false};
  const due = await input.query<{
    id: string;
    flow: string;
    when_date: string | null;
    when_time: string | null;
    asked_at: string | Date | null;
    stopped_at: string | Date | null;
    address: string | null;
    phone: string | null;
    job_id: string | null;
    reminder_paused_at: string | Date | null;
  }>(
    `SELECT c.id, c.flow, c.job_id, c.phone,
            CASE WHEN c.flow = 'return' THEN COALESCE(NULLIF(j.key_return_date, ''), c.when_date) ELSE COALESCE(NULLIF(j.key_collect_date, ''), c.when_date) END AS when_date,
            CASE WHEN c.flow = 'return' THEN COALESCE(NULLIF(j.key_return_time, ''), c.when_time) ELSE COALESCE(NULLIF(j.key_collect_time, ''), c.when_time) END AS when_time,
            c.asked_at, c.stopped_at, c.address, j.reminder_paused_at
     FROM platform.tenant_chases c
     LEFT JOIN platform.jobs j ON j.notion_id = c.job_id
     WHERE c.stopped_at IS NULL AND c.flow IN ('collect', 'return')`,
  );
  for (const row of due) {
    if(await isHeld(row.job_id,JSON.stringify(["key-check",row.id,row.flow,row.when_date,row.when_time,n2ObservationTime(row.asked_at)])))continue;
    const askedAt = row.asked_at instanceof Date ? row.asked_at.toISOString() : row.asked_at ?? "";
    const stoppedAt = row.stopped_at instanceof Date ? row.stopped_at.toISOString() : row.stopped_at ?? "";
    if (!keyReminderDue({ id: row.id, flow: row.flow, whenDate: row.when_date ?? "", whenTime: row.when_time ?? "", askedAt, stoppedAt, paused: Boolean(row.reminder_paused_at) }, now)) continue;
    if (!reminderAllowed([row.phone ?? "", ...(await jobPhones(input.query, row.job_id ?? ""))], input.env)) continue;
    const flow: KeyFlow = row.flow === "return" ? "return" : "collect";
    const text = keyCheckText({ flow, address: row.address ?? "", whenLabel: visitWhenLabel(row.when_date ?? "", row.when_time ?? "") });
    const delivered = await input.send("sendMessage", { chat_id: chatId, text, disable_web_page_preview: true, reply_markup: keyCheckKeyboard(row.id, secret, signedCallback, flow === "return") });
    if (!delivered) continue;
    await input.query(`UPDATE platform.tenant_chases SET asked_at = now() WHERE id = $1`, [row.id]);
    keys += 1;
  }
  const backupPages = await loadNativeBackupPages(input.query);
  const vacant = await input.query<{ id: string; status: string | null; contact_state: string | null; address: string | null; asked: boolean | null; reminder_paused_at: string | Date | null }>(
    `SELECT j.notion_id AS id, j.status, j.contact_state, j.address, j.reminder_paused_at,
            EXISTS (SELECT 1 FROM platform.tenant_chases c WHERE c.job_id = j.notion_id AND c.flow IN ('vacant', 'collect', 'landlord')) AS asked
     FROM platform.jobs j
     WHERE j.contact_state = 'vacant_key_pickup'
       AND ${SQL_JOB_EXCLUDE_STAGE2C_J}`,
  );
  for (const job of vacant) {
    if(await isHeld(job.id,JSON.stringify(["vacant",job.id,job.status,job.asked])))continue;
    if (isMappedNativeCopy(job.id, backupPages)) continue;
    if (!vacantAskDue({ contactState: job.contact_state ?? "", status: job.status ?? "", alreadyAsked: Boolean(job.asked), paused: Boolean(job.reminder_paused_at) })) continue;
    if (!reminderAllowed(await jobPhones(input.query, job.id), input.env)) continue;
    const id = newChaseId();
    await input.query(
      `INSERT INTO platform.tenant_chases (id, job_id, step, status_snapshot, next_status, flow, address, intended_status)
       VALUES ($1, $2, 0, $3, '', 'vacant', $4, '')`,
      [id, job.id, job.status ?? "", job.address ?? ""],
    );
    const delivered = await input.send("sendMessage", {
      chat_id: chatId,
      text: `空置工单\n${job.address || "（没有地址）"}\n收钥匙，还是联系房东？`,
      disable_web_page_preview: true,
      reply_markup: vacantKeyboard(id, secret, signedCallback),
    });
    if (delivered) keys += 1;
  }
  const finished = await input.query<{ id: string; status: string | null; contact_state: string | null; address: string | null; keys_returned: boolean | null; asked: boolean | null; reminder_paused_at: string | Date | null }>(
    `SELECT j.notion_id AS id, j.status, j.contact_state, j.address, j.keys_returned, j.reminder_paused_at,
            EXISTS (SELECT 1 FROM platform.tenant_chases c WHERE c.job_id = j.notion_id AND c.flow = 'return') AS asked
     FROM platform.jobs j
     WHERE j.contact_state = 'vacant_key_pickup'
       AND ${SQL_JOB_EXCLUDE_STAGE2C_J}`,
  );
  for (const job of finished) {
    if(await isHeld(job.id,JSON.stringify(["return-prompt",job.id,job.status,job.asked])))continue;
    if (isMappedNativeCopy(job.id, backupPages)) continue;
    if (!returnPromptDue({ status: job.status ?? "", contactState: job.contact_state ?? "", keysReturned: Boolean(job.keys_returned), alreadyAsked: Boolean(job.asked), paused: Boolean(job.reminder_paused_at) })) continue;
    if (!reminderAllowed(await jobPhones(input.query, job.id), input.env)) continue;
    const id = newChaseId();
    await input.query(
      `INSERT INTO platform.tenant_chases (id, job_id, step, status_snapshot, next_status, flow, address, intended_status)
       VALUES ($1, $2, 0, $3, 'In Progress (Return Key)', 'return', $4, 'In Progress (Return Key)')`,
      [id, job.id, job.status ?? "", job.address ?? ""],
    );
    const delivered = await input.send("sendMessage", {
      chat_id: chatId,
      text: `钥匙要还了\n${job.address || "（没有地址）"}\n先选日期。这时不给物业发邮件。`,
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [[{ text: "选还钥匙时间", callback_data: signedCallback("kt", id, secret) }], [{ text: "PM 让等 / Waiting", callback_data: signedCallback("kw", id, secret) }]] },
    });
    if (delivered) keys += 1;
  }
  const paused = await input.query<{
    id: string;
    address: string | null;
    status_raw: string | null;
    status_at_pause: string | null;
    paused_at: string | Date | null;
    follow_date: string | null;
    follow_time: string | null;
    reminded_at: string | Date | null;
    chase_id: string | null;
  }>(
    `SELECT j.notion_id AS id, j.address, j.status_raw, j.reminder_status_at_pause AS status_at_pause,
            j.reminder_paused_at AS paused_at, j.waiting_follow_date AS follow_date, j.waiting_follow_time AS follow_time,
            j.waiting_reminded_at AS reminded_at, j.reminder_chase_id AS chase_id
     FROM platform.jobs j
     WHERE j.reminder_paused_at IS NOT NULL`,
  );
  for (const job of paused) {
    if(await isHeld(job.id,JSON.stringify(["waiting",job.id,job.status_raw,n2ObservationTime(job.paused_at),job.follow_date,job.follow_time,n2ObservationTime(job.reminded_at)])))continue;
    if (isMappedNativeCopy(job.id, backupPages)) continue;
    const statusNow = job.status_raw ?? "";
    const statusAtPause = job.status_at_pause ?? "";
    if (shouldResume(statusNow, statusAtPause)) {
      await input.query(
        `UPDATE platform.jobs
         SET reminder_paused_at = NULL, reminder_pause_status = '', reminder_status_at_pause = '',
             waiting_follow_date = '', waiting_follow_time = '', waiting_reminded_at = NULL, waiting_calendar_plan = ''
         WHERE notion_id = $1`,
        [job.id],
      );
      continue;
    }
    const pausedAt = job.paused_at instanceof Date ? job.paused_at.toISOString() : job.paused_at ?? "";
    const remindedAt = job.reminded_at instanceof Date ? job.reminded_at.toISOString() : job.reminded_at ?? "";
    if (!waitingFollowUpDue({ pausedAt, followDate: job.follow_date ?? "", followTime: job.follow_time ?? "", lastRemindedAt: remindedAt }, now)) continue;
    if (!reminderAllowed(await jobPhones(input.query, job.id), input.env)) continue;
    const chaseId = /^[0-9a-f]{16}$/.test(job.chase_id ?? "") ? job.chase_id ?? "" : "";
    const delivered = await input.send("sendMessage", {
      chat_id: chatId,
      text: `还在等\n${job.address || "（没有地址）"}\n可以开工，或再选一个日期。`,
      disable_web_page_preview: true,
      reply_markup: chaseId ? resumeKeyboard(chaseId, secret, signedCallback) : { inline_keyboard: [] },
    });
    if (!delivered) continue;
    await input.query(`UPDATE platform.jobs SET waiting_reminded_at = now() WHERE notion_id = $1`, [job.id]);
    keys += 1;
  }
  let opportunities = 0;
  try {
    opportunities = await sendOpportunityReminders({ env: input.env, now, send: input.send });
  } catch {
    opportunities = 0;
  }
  return { sent: nag.sent + keys + opportunities, reason: "done", chase: nag.sent, keys, opportunities, quoteApproved: approved.advanced.length,...reportN2AutomationHolds("reminder-check",held+(nag.held??0)+(approved.held??0)) };
}
