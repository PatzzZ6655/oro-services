import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { companyName, type FeedbackBusiness } from "@/lib/platform/feedback/copy";
import { mapsUrl } from "@/lib/platform-jobs/sample";

export type AlertEnv = {
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_ALERT_CHAT_ID?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_ALERTS_ENABLED?: string;
  PLATFORM_AUTOMATION_LIVE?: string;
};

export const alertSkippedLog = "Telegram alert skipped: bot token or chat id is not set.";
export const alertsDisabledLog = "Telegram alert skipped: alerts are not enabled.";

/** Pat's alert chat. Customer mail stays off unless the go-live switch is on. */
export function alertsEnabled(env: AlertEnv): boolean {
  return env.PLATFORM_AUTOMATION_LIVE === "1" || env.TELEGRAM_ALERTS_ENABLED === "1";
}

export function alertCredentials(env: AlertEnv): { token: string; chatId: string } | null {
  const token = env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chatId = env.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
  if (!token || !chatId) return null;
  return { token, chatId };
}

/** Daytime nag window: 08:00 through 20:59 Melbourne. */
export function nagWindow(hour: number): boolean {
  return hour >= 8 && hour < 21;
}

export function melbourneHour(now = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", hour: "numeric", hourCycle: "h23" }).format(now));
}

/** A nag is due when the flag is still open and the last alert is at least 24 hours old. */
export function nagDue(lastAlertAt: string | null, now: Date): boolean {
  if (!lastAlertAt?.trim()) return true;
  const then = Date.parse(lastAlertAt);
  if (!Number.isFinite(then)) return true;
  return now.getTime() - then >= 24 * 60 * 60 * 1000;
}

export function shouldNag(lastAlertAt: string | null, now = new Date()): boolean {
  return nagWindow(melbourneHour(now)) && nagDue(lastAlertAt, now);
}

export function alertText(input: { business: FeedbackBusiness; address: string; stars: number; score?: number | null; comment: string; receivedAt: string; reviewUrl: string; nag?: boolean }): string {
  const when = new Date(input.receivedAt);
  const clock = Number.isNaN(when.getTime())
    ? input.receivedAt
    : new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(when);
  const place = input.address.trim();
  return [
    input.nag ? "仍未解决" : "需要跟进",
    companyName(input.business),
    place ? `地址：${mapsUrl(place)}` : "地址：（没有地址）",
    input.score == null ? `星级：${input.stars}` : `评分：${input.score}/10`,
    `评论：${input.comment.trim() || "（无）"}`,
    `时间：${clock}`,
    `评价：${input.reviewUrl}`,
  ].join("\n");
}

export function newCallbackId(): string {
  return randomBytes(8).toString("hex");
}

export function resolvedText(current: string): string {
  return current.includes("✅ 已解决") ? current : `${current.trim()}\n\n✅ 已解决`;
}

/** Clears the follow-up flag for a signed button. It does not change the job status. */
export async function applyResolveCallback(input: {
  update: unknown;
  secret: string;
  expectedChatId: string;
  lookup: (id: string) => Promise<string | null>;
  clear: (jobId: string) => Promise<void>;
  send: (method: string, body: Record<string, unknown>) => Promise<void>;
}): Promise<"ignored" | "chat" | "unknown" | "resolved"> {
  const parsed = readCallbackUpdate(input.update, input.secret);
  if (!parsed) return "ignored";
  if (!input.expectedChatId || parsed.chatId !== input.expectedChatId) {
    await input.send("answerCallbackQuery", { callback_query_id: parsed.callbackQueryId, text: "未授权" });
    return "chat";
  }
  const jobId = await input.lookup(parsed.callbackId);
  if (!jobId) {
    await input.send("answerCallbackQuery", { callback_query_id: parsed.callbackQueryId, text: "找不到这条跟进" });
    return "unknown";
  }
  await input.clear(jobId);
  await input.send("answerCallbackQuery", { callback_query_id: parsed.callbackQueryId, text: "已解决" });
  if (parsed.messageId !== null) {
    await input.send("editMessageText", {
      chat_id: input.expectedChatId,
      message_id: parsed.messageId,
      text: resolvedText(parsed.text),
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [] },
    });
  }
  return "resolved";
}

export function resolveKeyboard(id: string, secret: string): { inline_keyboard: { text: string; callback_data: string }[][] } {
  return { inline_keyboard: [[{ text: "已解决", callback_data: signedCallbackData(id, secret) }]] };
}

export function webhookAuthorized(header: string | null, secret: string): boolean {
  const expected = secret.trim();
  const given = (header ?? "").trim();
  if (expected.length < 16 || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

export type CallbackUpdate = {
  callbackId: string;
  callbackQueryId: string;
  chatId: string;
  messageId: number | null;
  text: string;
};

export function readCallbackUpdate(update: unknown, secret: string): CallbackUpdate | null {
  if (!update || typeof update !== "object") return null;
  const query = (update as { callback_query?: unknown }).callback_query;
  if (!query || typeof query !== "object") return null;
  const row = query as { id?: unknown; data?: unknown; message?: { message_id?: unknown; text?: unknown; chat?: { id?: unknown } } };
  const callbackId = typeof row.data === "string" ? readSignedCallback(row.data, secret) : null;
  if (!callbackId || typeof row.id !== "string") return null;
  const chat = row.message?.chat?.id;
  const chatId = typeof chat === "number" || typeof chat === "string" ? String(chat) : "";
  const messageId = typeof row.message?.message_id === "number" ? row.message.message_id : null;
  const text = typeof row.message?.text === "string" ? row.message.text : "";
  return { callbackId, callbackQueryId: row.id, chatId, messageId, text };
}

/** Signs a callback id so a guessed value fails before the database lookup. */
export function signCallback(id: string, secret: string): string {
  return createHmac("sha256", secret).update(id).digest("hex").slice(0, 16);
}

export function signedCallbackData(id: string, secret: string): string {
  return `ok.${id}${signCallback(id, secret)}`;
}

export function readSignedCallback(value: string, secret: string): string | null {
  const match = /^ok\.([0-9a-f]{16})([0-9a-f]{16})$/.exec(value.trim());
  if (!match || !secret.trim()) return null;
  const id = match[1]!;
  const given = Buffer.from(match[2]!);
  const expected = Buffer.from(signCallback(id, secret));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return id;
}
