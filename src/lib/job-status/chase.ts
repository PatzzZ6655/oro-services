import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Query } from "@/lib/jobs/queries";
import { emergencyHelpDraft, tenantChaseEmail, tenantChaseSms } from "@/lib/job-status/copy";
import { bookingTargetStatus } from "@/lib/job-status/booking-plan";
import { bookedStatus, contactingTenantStatusOrder } from "@/lib/job-status/map";
import { isTestJob, logSkippedNotTest, patAlertsRealJobs, patTelegramAllowed } from "@/lib/platform/test-job";
import { editOriginalReminder, pageUrlKeyboard } from "@/lib/job-status/telegram-handled";
import { addressLine, alertTidyEnabled, mapsButton, smsButton, tidyFields, tidyText, withUrlRow, type Keyboard } from "@/lib/job-status/alert-format";

/** How long a chase waits with no status change before the reminder. */
export const chaseWaitMs = 24 * 60 * 60 * 1000;
export const emergencyChaseWaitMs = 2 * 60 * 60 * 1000;

export const testChasePhone = "0430016655";

export const alertSkippedLog = "Telegram alert skipped: bot token or chat id is not set.";

/** A Telegram page link stays valid for two hours from the moment the button is tapped. */
export const chasePageTtlMs = 2 * 60 * 60 * 1000;

export type ChaseStep = 1 | 2 | 3;

/** Chase and key reminders. Feedback alerts stay on TELEGRAM_ALERTS_ENABLED and do not turn this on. */
export function chaseEnabled(env: NodeJS.ProcessEnv | { CHASE_REMINDERS_ENABLED?: string; TELEGRAM_ALERTS_ENABLED?: string } = {}): boolean {
  return (env as { CHASE_REMINDERS_ENABLED?: string }).CHASE_REMINDERS_ENABLED === "1";
}

const stageChaseStatuses = ["Quoting (Contacting Tenant)", "In Progress (Contacting Tenant)", "Aftercare (Contacting Tenant)"];

/**
 * Direct jobs move Contacting Tenant 1, then 2, then 3 Cc PM.
 * Contacting Tenant 0 is only "created, not contacted".
 * A quote, in-progress, or aftercare contacting label stays put while the step number advances.
 */
export function chaseNextStatus(step: ChaseStep, current = ""): string {
  if (stageChaseStatuses.includes(current.trim())) return current.trim();
  if (step === 1) return contactingTenantStatusOrder[1];
  if (step === 2) return contactingTenantStatusOrder[2];
  return contactingTenantStatusOrder[3];
}

export function chaseSmsKind(templateId: string): ChaseStep | null {
  if (templateId === "first-visit") return 1;
  if (templateId === "follow-up") return 2;
  return null;
}

export function melbourneHour(now = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", hour: "numeric", hourCycle: "h23" }).format(now));
}

/** Normal reminders only run from 08:00 through 20:59 Melbourne. */
export function chaseWindow(now = new Date()): boolean {
  const hour = melbourneHour(now);
  return hour >= 8 && hour < 21;
}

export function chaseDue(recordedAt: string, statusNow: string, snapshot: string, now = new Date(), waitMs = chaseWaitMs): boolean {
  if (statusNow.trim() !== snapshot.trim()) return false;
  const then = Date.parse(recordedAt);
  if (!Number.isFinite(then)) return false;
  return now.getTime() - then >= waitMs && chaseWindow(now);
}

/**
 * Emergency ignores quiet hours for the first ping.
 * That step then stays quiet, unless the first ping was outside 08:00–20:59:
 * the next check inside the window sends one morning reminder, and then stops.
 * A normal chase still waits for the window and can repeat after another full wait.
 */
export function chaseShouldRemind(input: {
  flow?: string | null;
  recordedAt: string;
  remindedAt?: string;
  statusNow: string;
  snapshot: string;
  now?: Date;
}): boolean {
  const now = input.now ?? new Date();
  const statusNow = input.statusNow.trim();
  const snapshot = input.snapshot.trim();
  if (!statusNow || statusNow !== snapshot) return false;
  const emergency = input.flow === "emergency";
  const wait = emergency ? emergencyChaseWaitMs : chaseWaitMs;
  if (!emergency) {
    if (!chaseDue(input.recordedAt, statusNow, snapshot, now, wait)) return false;
    if (input.remindedAt && !chaseDue(input.remindedAt, statusNow, statusNow, now, wait)) return false;
    return true;
  }
  const recorded = Date.parse(input.recordedAt);
  if (!Number.isFinite(recorded) || now.getTime() - recorded < wait) return false;
  const remindedAt = input.remindedAt?.trim() ?? "";
  if (!remindedAt) return true;
  const reminded = Date.parse(remindedAt);
  if (!Number.isFinite(reminded)) return true;
  return !chaseWindow(new Date(reminded)) && chaseWindow(now);
}

/** A real chase that was already due when real-job alerts were first turned on. It is not sent. */
export function chaseBacklog(input: { phone?: string | null; flow?: string | null; recordedAt: string; seededAt: Date | null }): boolean {
  if (!input.seededAt || isTestJob(input.phone)) return false;
  const wait = input.flow === "emergency" ? emergencyChaseWaitMs : chaseWaitMs;
  const recorded = Date.parse(input.recordedAt);
  return Number.isFinite(recorded) && recorded + wait <= input.seededAt.getTime();
}

export type ChaseAlertWhen = { when: "now" | "24h"; reason: string };

/** What Pat would be told, after the first-run backlog is left alone. */
export function chaseAlertWhen(input: {
  flow?: string | null;
  recordedAt: string;
  remindedAt?: string;
  statusNow: string;
  snapshot: string;
  phone?: string | null;
  now?: Date;
  seededAt?: Date | null;
}): ChaseAlertWhen | null {
  const now = input.now ?? new Date();
  if (chaseBacklog({ phone: input.phone, flow: input.flow, recordedAt: input.recordedAt, seededAt: input.seededAt ?? null })) return null;
  const statusNow = input.statusNow.trim();
  const snapshot = input.snapshot.trim();
  if (!statusNow || statusNow !== snapshot) return null;
  const emergency = input.flow === "emergency";
  const wait = emergency ? emergencyChaseWaitMs : chaseWaitMs;
  const recorded = Date.parse(input.recordedAt);
  if (!Number.isFinite(recorded)) return null;
  if (chaseShouldRemind({ ...input, now })) {
    const night = input.remindedAt && !chaseWindow(new Date(input.remindedAt));
    return { when: "now", reason: emergency ? (night ? "emergency morning follow-up" : "emergency chase due") : "chase due" };
  }
  const horizon = now.getTime() + 24 * 60 * 60 * 1000;
  if (recorded + wait > now.getTime() && recorded + wait <= horizon) {
    return { when: "24h", reason: emergency ? "emergency chase becomes due within 24 hours" : "chase becomes due within 24 hours" };
  }
  if (!emergency && now.getTime() - recorded >= wait && !chaseWindow(now)) {
    return { when: "24h", reason: "chase due, waiting for 08:00–20:59" };
  }
  if (emergency && input.remindedAt && !chaseWindow(new Date(input.remindedAt)) && !chaseWindow(now)) {
    return { when: "24h", reason: "emergency morning follow-up" };
  }
  return null;
}

export const chaseOpenSql = `SELECT c.id, c.job_id, c.step, c.status_snapshot, c.recorded_at, c.phone, c.tenant_name, c.address, c.reminded_at, c.flow,
            j.status_raw AS status_now, j.reminder_paused_at
     FROM platform.tenant_chases c
     LEFT JOIN platform.jobs j ON j.notion_id = c.job_id
     WHERE c.stopped_at IS NULL AND j.reminder_paused_at IS NULL`;

export function chase2Sms(input: { name: string; brand: string; address: string }): string {
  return tenantChaseSms(2, input);
}

export function chase3Draft(input: { name: string; brand: string; address: string; subject: string; threadId: string; pmEmail: string }): {
  subject: string;
  inReplyTo: string;
  references: string;
  cc: string;
  to: string;
  body: string;
  sends: false;
} {
  const draft = tenantChaseEmail(input);
  return { subject: draft.subject, inReplyTo: draft.inReplyTo, references: draft.references, cc: draft.cc, to: "", body: draft.body, sends: false };
}

export function shadowCalendar(input: { address: string; start: string }): { title: string; start: string; created: false } {
  return { title: `${input.address.trim()}_Schedule Created`, start: input.start, created: false };
}

export function newChaseId(): string {
  return randomBytes(8).toString("hex");
}

function sign(id: string, secret: string): string {
  return createHmac("sha256", secret).update(id).digest("hex").slice(0, 16);
}

export function signedCallback(prefix: string, id: string, secret: string): string {
  return `${prefix}.${id}${sign(id, secret)}`;
}

export function readSignedCallback(value: string, secret: string, prefixes: readonly string[]): { prefix: string; id: string } | null {
  const match = /^([a-z]{2})\.([0-9a-f]{16})([0-9a-f]{16})$/.exec(value.trim());
  if (!match || secret.trim().length < 16 || !prefixes.includes(match[1]!)) return null;
  const id = match[2]!;
  const given = Buffer.from(match[3]!);
  const expected = Buffer.from(sign(id, secret));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return { prefix: match[1]!, id };
}

export function chaseCallback(kind: "next" | "replied" | "book", id: string, secret: string): string {
  const prefix = kind === "book" ? "cb" : kind === "replied" ? "cr" : "cn";
  return signedCallback(prefix, id, secret);
}

export function readChaseCallback(value: string, secret: string): { kind: "next" | "replied" | "book"; id: string } | null {
  const match = /^(cn|cr|cb)\.([0-9a-f]{16})([0-9a-f]{16})$/.exec(value.trim());
  if (!match || secret.trim().length < 16) return null;
  const id = match[2]!;
  const given = Buffer.from(match[3]!);
  const expected = Buffer.from(sign(id, secret));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const kind = match[1] === "cb" ? "book" : match[1] === "cr" ? "replied" : "next";
  return { kind, id };
}

export function bookToken(jobId: string, secret: string, expiresAt: number): string {
  const body = Buffer.from(JSON.stringify({ j: jobId, e: expiresAt }), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function readBookToken(token: string, secret: string, now = Date.now()): { jobId: string } | null {
  const [body, sig] = token.split(".");
  if (!body || !sig || secret.trim().length < 16) return null;
  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { j?: unknown; e?: unknown };
    if (typeof parsed.j !== "string" || typeof parsed.e !== "number" || parsed.e < now) return null;
    return { jobId: parsed.j };
  } catch {
    return null;
  }
}

export type ChasePageKind = "book" | "next" | "landlord" | "when" | "draft" | "wait";

export type ChasePage = { jobId: string; chaseId: string; kind: ChasePageKind; step: ChaseStep; reschedule?: boolean };

export function chasePageToken(page: ChasePage, secret: string, expiresAt: number): string {
  const body = Buffer.from(JSON.stringify({ j: page.jobId, c: page.chaseId, k: page.kind, s: page.step, e: expiresAt, r: page.reschedule ? 1 : 0 }), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function readChasePageToken(token: string, secret: string, now = Date.now()): ChasePage | null {
  const [body, sig] = token.split(".");
  if (!body || !sig || secret.trim().length < 16) return null;
  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { j?: unknown; c?: unknown; k?: unknown; s?: unknown; e?: unknown; r?: unknown };
    const step = parsed.s === 1 || parsed.s === 2 || parsed.s === 3 ? parsed.s : 0;
    const kind = parsed.k === "book" || parsed.k === "next" || parsed.k === "landlord" || parsed.k === "when" || parsed.k === "draft" || parsed.k === "wait" ? parsed.k : "";
    if (typeof parsed.j !== "string" || typeof parsed.c !== "string" || !kind || !step || typeof parsed.e !== "number" || parsed.e < now) return null;
    return { jobId: parsed.j, chaseId: parsed.c, kind, step, reschedule: parsed.r === 1 };
  } catch {
    return null;
  }
}

export function webhookAuthorized(header: string | null, secret: string): boolean {
  const expected = secret.trim();
  const given = (header ?? "").trim();
  if (expected.length < 16 || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

export function chaseReminderText(input: { step: number; address: string; tenantName: string; phone: string }): string {
  return [
    `联系租客 · 第 ${input.step} 次还没回`,
    input.address.trim() || "（没有地址）",
    `租客：${input.tenantName.trim() || "（没有名字）"}`,
    `电话：${input.phone.trim() || "（没有电话）"}`,
  ].join("\n");
}

/** LUM-82 tidy layout (only when TELEGRAM_ALERT_TIDY=1): 📞 title, address as a Maps link, tenant · phone. */
export function chaseReminderTidyText(input: { step: number; address: string; tenantName: string; phone: string }): string {
  const who = [input.tenantName.trim() || "（没有名字）", input.phone.trim() || "（没有电话）"].join(" · ");
  return tidyText({
    emoji: "📞",
    title: `联系租客 · 第 ${input.step} 次还没回`,
    details: [addressLine(input.address), `👤 ${escapeForChase(who)}`],
  });
}

function escapeForChase(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** The reminder asks Pat, because the app cannot read his iPhone messages. */
export function chaseKeyboard(id: string, secret: string): { inline_keyboard: { text: string; callback_data: string }[][] } {
  return {
    inline_keyboard: [
      [{ text: "还没回", callback_data: chaseCallback("next", id, secret) }],
      [{ text: "已回复，时间待确定", callback_data: chaseCallback("replied", id, secret) }],
      [{ text: "约好了", callback_data: chaseCallback("book", id, secret) }],
    ],
  };
}

export type ChaseContact = {
  jobId: string;
  step: number;
  statusSnapshot: string;
  phone: string;
  tenantName: string;
  address: string;
  brand: string;
  pmEmail: string;
  threadId: string;
  subject: string;
  emergency?: boolean;
};

export function confirmBooking(input: { address: string; start: string; status?: string; business?: "emoro" | "emporo" }): {
  status: string;
  calendar: { title: string; start: string; created: false };
  stopped: true;
  writesNotion: false;
  sends: false;
} {
  const business = input.business === "emporo" ? "emporo" : "emoro";
  const next = input.status ? bookingTargetStatus(business, "book", 1, input.status) : bookedStatus;
  return {
    status: next || bookedStatus,
    calendar: shadowCalendar(input),
    stopped: true,
    writesNotion: false,
    sends: false,
  };
}

export function nextStepView(input: ChaseContact): 
  | { kind: "sms"; step: 2; text: string; nextStatus: string; sends: false }
  | { kind: "email"; step: 3; nextStatus: string; draft: ReturnType<typeof chase3Draft> } {
  if (input.step <= 1) {
    return { kind: "sms", step: 2, text: chase2Sms({ name: input.tenantName, brand: input.brand, address: input.address }), nextStatus: chaseNextStatus(2, input.statusSnapshot), sends: false };
  }
  if (input.emergency) {
    const draft = emergencyHelpDraft({ brand: input.brand, address: input.address, pmEmail: input.pmEmail, subject: input.subject, threadId: input.threadId });
    return { kind: "email", step: 3, nextStatus: chaseNextStatus(3, input.statusSnapshot), draft: { subject: draft.subject, inReplyTo: draft.inReplyTo, references: draft.references, cc: draft.cc, to: draft.to, body: draft.body, sends: false } };
  }
  return {
    kind: "email",
    step: 3,
    nextStatus: chaseNextStatus(3, input.statusSnapshot),
    draft: chase3Draft({ name: input.tenantName, brand: input.brand, address: input.address, subject: input.subject, threadId: input.threadId, pmEmail: input.pmEmail }),
  };
}

export function insertChase(input: {
  id?: string;
  jobId: string;
  step: 1 | 2;
  status: string;
  phone: string;
  tenantName: string;
  address: string;
  brand: string;
  pmEmail?: string;
  threadId?: string;
  subject?: string;
}): { text: string; params: unknown[]; id: string; nextStatus: string; sends: false } {
  const id = input.id ?? newChaseId();
  const nextStatus = chaseNextStatus(input.step, input.status);
  return {
    id,
    nextStatus,
    sends: false,
    text: `INSERT INTO platform.tenant_chases
      (id, job_id, step, status_snapshot, next_status, phone, tenant_name, address, brand, pm_email, thread_id, subject, intended_status)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $5)`,
    params: [
      id,
      input.jobId,
      input.step,
      input.status,
      nextStatus,
      input.phone,
      input.tenantName,
      input.address,
      input.brand,
      input.pmEmail ?? "",
      input.threadId ?? "",
      input.subject ?? "",
    ],
  };
}

type CallbackQuery = {
  id?: unknown;
  data?: unknown;
  message?: { message_id?: unknown; text?: unknown; entities?: unknown; chat?: { id?: unknown } };
};

export async function applyChaseCallback(input: {
  update: unknown;
  secret: string;
  expectedChatId: string;
  origin: string;
  now?: number;
  lookup: (id: string) => Promise<ChaseContact | null>;
  send: (method: string, body: Record<string, unknown>) => Promise<boolean>;
  onReplied?: (chase: ChaseContact) => Promise<void>;
  onBook?: (chase: ChaseContact) => Promise<void>;
}): Promise<"ignored" | "chat" | "unknown" | "book" | "next" | "replied"> {
  const query = input.update && typeof input.update === "object" ? (input.update as { callback_query?: CallbackQuery }).callback_query : undefined;
  const data = query && typeof query.data === "string" ? query.data : "";
  const parsed = readChaseCallback(data, input.secret);
  if (!parsed || !query || typeof query.id !== "string") return "ignored";
  const chat = query.message?.chat?.id;
  const chatId = typeof chat === "number" || typeof chat === "string" ? String(chat) : "";
  if (!input.expectedChatId || chatId !== input.expectedChatId) {
    await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "未授权" });
    return "chat";
  }
  const chase = await input.lookup(parsed.id);
  if (!chase) {
    await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "找不到这条跟进" });
    return "unknown";
  }
  if (parsed.kind === "replied") {
    if (input.onReplied) await input.onReplied(chase);
    await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "已标为时间待确定" });
    return "replied";
  }
  const page = chasePageToken(
    { jobId: chase.jobId, chaseId: parsed.id, kind: parsed.kind, step: chase.step === 2 ? 2 : chase.step === 3 ? 3 : 1 },
    input.secret,
    (input.now ?? Date.now()) + chasePageTtlMs,
  );
  const origin = input.origin.replace(/\/$/, "");
  if (parsed.kind === "book" && input.onBook) await input.onBook(chase);
  const url = parsed.kind === "book"
    ? `${origin}/jobs/schedule?job=${encodeURIComponent(chase.jobId)}&t=${encodeURIComponent(page)}`
    : `${origin}/chase/next/${page}`;
  const label = parsed.kind === "book" ? "约好了" : "还没回";
  await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "打开页面" });
  await editOriginalReminder({
    send: input.send,
    chatId: input.expectedChatId,
    message: query.message,
    now: new Date(input.now ?? Date.now()),
    replyMarkup: pageUrlKeyboard(label, url),
  });
  return parsed.kind;
}

export const patAlertSeedId = "pat-alerts-real-jobs";

async function readPatAlertSeed(query: Query, env: object): Promise<Date | null> {
  if (!patAlertsRealJobs(env)) return null;
  const rows = await query<{ seeded_at: string | Date | null }>(`SELECT seeded_at FROM platform.pat_alert_seed WHERE id = $1`, [patAlertSeedId]);
  const value = rows[0]?.seeded_at;
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function asIso(value: string | Date | null | undefined): string {
  if (!value) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export async function runChaseNag(input: {
  env: NodeJS.ProcessEnv | { CHASE_REMINDERS_ENABLED?: string; TELEGRAM_ALERTS_ENABLED?: string; TELEGRAM_BOT_TOKEN?: string; TELEGRAM_ALERT_CHAT_ID?: string; TELEGRAM_WEBHOOK_SECRET?: string };
  now?: Date;
  origin?: string;
  query: Query;
  send: (method: string, body: Record<string, unknown>) => Promise<boolean>;
}): Promise<{ sent: number; reason: string }> {
  const env = input.env as { CHASE_REMINDERS_ENABLED?: string; TELEGRAM_ALERTS_ENABLED?: string; TELEGRAM_BOT_TOKEN?: string; TELEGRAM_ALERT_CHAT_ID?: string; TELEGRAM_WEBHOOK_SECRET?: string };
  if (!chaseEnabled(env)) return { sent: 0, reason: "disabled" };
  const now = input.now ?? new Date();
  const token = env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chatId = env.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
  const secret = env.TELEGRAM_WEBHOOK_SECRET?.trim() ?? "";
  if (!token || !chatId) {
    console.info(alertSkippedLog);
    return { sent: 0, reason: "unconfigured" };
  }
  if (secret.length < 16) return { sent: 0, reason: "secret" };
  const seededAt = await readPatAlertSeed(input.query, env);
  const rows = await input.query<{
    id: string;
    job_id?: string;
    step: number;
    status_snapshot: string;
    recorded_at: string | Date;
    phone: string | null;
    tenant_name: string | null;
    address: string | null;
    reminded_at: string | Date | null;
    status_now: string | null;
    reminder_paused_at: string | Date | null;
    flow: string | null;
  }>(chaseOpenSql);
  let sent = 0;
  for (const row of rows) {
    if (row.reminder_paused_at) continue;
    const statusNow = (row.status_now ?? "").trim();
    const recordedAt = asIso(row.recorded_at);
    const remindedAt = asIso(row.reminded_at);
    if (chaseBacklog({ phone: row.phone, flow: row.flow, recordedAt, seededAt })) continue;
    if (!chaseShouldRemind({ flow: row.flow, recordedAt, remindedAt, statusNow, snapshot: row.status_snapshot, now })) continue;
    if (!patTelegramAllowed(row.phone ?? "", env)) {
      logSkippedNotTest();
      continue;
    }
    const tidy = alertTidyEnabled(env);
    const fields = { step: row.step, address: row.address ?? "", tenantName: row.tenant_name ?? "", phone: row.phone ?? "" };
    const text = tidy ? chaseReminderTidyText(fields) : chaseReminderText(fields);
    const keyboard: Keyboard = tidy
      ? withUrlRow(chaseKeyboard(row.id, secret), [mapsButton(fields.address), smsButton({ jobId: row.job_id })])
      : chaseKeyboard(row.id, secret);
    const delivered = await input.send("sendMessage", { chat_id: chatId, text, reply_markup: keyboard, ...(tidy ? tidyFields(false) : { disable_web_page_preview: true }) });
    if (!delivered) continue;
    await input.query(`UPDATE platform.tenant_chases SET reminded_at = now() WHERE id = $1`, [row.id]);
    sent += 1;
  }
  return { sent, reason: "done" };
}

/** Forum topic for chase and key reminders. Unset or non-numeric leaves the message in the chat root. */
export function jobsThreadId(raw = process.env.TELEGRAM_JOBS_THREAD_ID): number | undefined {
  const trimmed = raw?.trim() ?? "";
  if (!/^\d+$/.test(trimmed)) return undefined;
  return Number(trimmed);
}

/** Adds the Jobs topic to sendMessage only. Other methods, including callback answers, stay unchanged. */
export function withJobsThread(method: string, body: unknown, threadId = jobsThreadId()): unknown {
  if (method !== "sendMessage" || threadId === undefined) return body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  return { ...(body as Record<string, unknown>), message_thread_id: threadId };
}

export type TelegramSendOptions = {
  disable_notification?: boolean;
  reply_markup?: unknown;
};

export function stripTelegramHtml(text: string): string {
  return text.replace(/<[^>]*>/g, "");
}

function telegramRecord(body: unknown, options?: TelegramSendOptions): Record<string, unknown> | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = { ...(body as Record<string, unknown>) };
  if (options?.disable_notification !== undefined) record.disable_notification = options.disable_notification;
  if (options?.reply_markup !== undefined) record.reply_markup = options.reply_markup;
  return record;
}

function parseError(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const description = (payload as { description?: unknown }).description;
  return typeof description === "string" && /parse entities|can't parse|unsupported start tag/i.test(description);
}

function messageIdOf(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const result = (payload as { result?: { message_id?: unknown } }).result;
  const id = result?.message_id;
  return typeof id === "number" ? String(id) : "";
}

export async function postTelegram(token: string, method: string, body: unknown, fetchImpl: typeof fetch, options?: TelegramSendOptions): Promise<boolean> {
  if (!token.trim()) return false;
  const record = telegramRecord(body, options);
  if (!record) return false;
  const send = async (payload: Record<string, unknown>) => {
    const response = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(withJobsThread(method, payload)),
      signal: AbortSignal.timeout(15_000),
    });
    const json = await response.json().catch(() => null);
    const messageId = messageIdOf(json);
    if (messageId) console.info(`telegram ${method} message_id=${messageId}`);
    return { ok: response.ok, status: response.status, json };
  };
  try {
    const first = await send(record);
    if (first.ok) return true;
    if (first.status === 400 && record.parse_mode === "HTML" && parseError(first.json) && typeof record.text === "string") {
      const plain: Record<string, unknown> = { ...record, text: stripTelegramHtml(record.text) };
      delete plain.parse_mode;
      const retry = await send(plain);
      return retry.ok;
    }
    return false;
  } catch {
    return false;
  }
}
