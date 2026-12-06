import { chasePageToken, chasePageTtlMs, readSignedCallback, type ChasePageKind } from "@/lib/job-status/chase";
import { collectedStatus, resumeKeyboard, resumeWorkStatus, waitingStatus, type KeyFlow } from "@/lib/job-status/keys";
import { signedCallback } from "@/lib/job-status/chase";
import { finishStatus } from "@/lib/job-status/map";

export function callbackFamily(data: string): "ok" | "chase" | "key" | "wait" | "opportunity" | "unknown" {
  if (data.startsWith("ok.")) return "ok";
  if (data.startsWith("cb.") || data.startsWith("cn.") || data.startsWith("cr.")) return "chase";
  if (data.startsWith("kc.") || data.startsWith("kl.") || data.startsWith("ky.") || data.startsWith("kn.") || data.startsWith("kt.")) return "key";
  if (data.startsWith("kw.") || data.startsWith("kr.")) return "wait";
  if (data.startsWith("od.") || data.startsWith("os.")) return "opportunity";
  return "unknown";
}

type CallbackQuery = {
  id?: unknown;
  data?: unknown;
  message?: { message_id?: unknown; text?: unknown; chat?: { id?: unknown } };
};

function callbackQuery(update: unknown): CallbackQuery | null {
  if (!update || typeof update !== "object") return null;
  const query = (update as { callback_query?: CallbackQuery }).callback_query;
  return query && typeof query === "object" ? query : null;
}

function chatOf(query: CallbackQuery): string {
  const chat = query.message?.chat?.id;
  return typeof chat === "number" || typeof chat === "string" ? String(chat) : "";
}

export type KeyLookup = { jobId: string; flow: string; address: string };

/**
 * ok. is PR #132's follow-up button. It clears needs_follow_up and does not change Status.
 * Merge #132 first if both touch this webhook, then keep this dispatcher.
 */
export async function applyOkCallback(input: {
  update: unknown;
  secret: string;
  expectedChatId: string;
  lookup: (id: string) => Promise<string | null>;
  clearFlag: (jobId: string) => Promise<void>;
  send: (method: string, body: Record<string, unknown>) => Promise<boolean>;
}): Promise<"ignored" | "chat" | "unknown" | "resolved"> {
  const query = callbackQuery(input.update);
  const data = query && typeof query.data === "string" ? query.data : "";
  const parsed = readSignedCallback(data, input.secret, ["ok"]);
  if (!parsed || !query || typeof query.id !== "string") return "ignored";
  if (!input.expectedChatId || chatOf(query) !== input.expectedChatId) {
    await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "未授权" });
    return "chat";
  }
  const jobId = await input.lookup(parsed.id);
  if (!jobId) {
    await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "找不到这条跟进" });
    return "unknown";
  }
  await input.clearFlag(jobId);
  await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "已解决" });
  const messageId = typeof query.message?.message_id === "number" ? query.message.message_id : null;
  const text = typeof query.message?.text === "string" ? query.message.text : "";
  if (messageId !== null) {
    await input.send("editMessageText", {
      chat_id: input.expectedChatId,
      message_id: messageId,
      text: text.includes("✅ 已解决") ? text : `${text.trim()}\n\n✅ 已解决`,
      reply_markup: { inline_keyboard: [] },
    });
  }
  return "resolved";
}

function pageUrl(origin: string, kind: ChasePageKind, jobId: string, chaseId: string, secret: string, now: number, reschedule = false): string {
  const token = chasePageToken({ jobId, chaseId, kind, step: 1, reschedule }, secret, now + chasePageTtlMs);
  return `${origin.replace(/\/$/, "")}/chase/${kind}/${token}`;
}

/** kc/kl open a form. ky on collect sets In Progress. ky on return opens the draft. kn/kt reschedule. */
export async function applyKeyCallback(input: {
  update: unknown;
  secret: string;
  expectedChatId: string;
  origin: string;
  now?: number;
  lookup: (id: string) => Promise<KeyLookup | null>;
  saveStatus: (id: string, status: string, stop: boolean) => Promise<void>;
  send: (method: string, body: Record<string, unknown>) => Promise<boolean>;
}): Promise<"ignored" | "chat" | "unknown" | "collect" | "landlord" | "collected" | "draft" | "reschedule"> {
  const query = callbackQuery(input.update);
  const data = query && typeof query.data === "string" ? query.data : "";
  const parsed = readSignedCallback(data, input.secret, ["kc", "kl", "ky", "kn", "kt"]);
  if (!parsed || !query || typeof query.id !== "string") return "ignored";
  if (!input.expectedChatId || chatOf(query) !== input.expectedChatId) {
    await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "未授权" });
    return "chat";
  }
  const row = await input.lookup(parsed.id);
  if (!row) {
    await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "找不到这条跟进" });
    return "unknown";
  }
  const now = input.now ?? Date.now();
  const flow: KeyFlow = row.flow === "return" ? "return" : "collect";
  if (parsed.prefix === "ky" && flow === "collect") {
    await input.saveStatus(parsed.id, collectedStatus, true);
    await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "状态（影子）：In Progress" });
    return "collected";
  }
  const kind: ChasePageKind = parsed.prefix === "kl" ? "landlord" : parsed.prefix === "ky" ? "draft" : "when";
  const reschedule = parsed.prefix === "kn" || parsed.prefix === "kt";
  const url = pageUrl(input.origin, kind, row.jobId, parsed.id, input.secret, now, reschedule);
  await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "打开页面" });
  await input.send("sendMessage", {
    chat_id: input.expectedChatId,
    text: url,
    reply_markup: { inline_keyboard: [[{ text: "打开", url }]] },
  });
  if (parsed.prefix === "kc") return "collect";
  if (parsed.prefix === "kl") return "landlord";
  if (parsed.prefix === "ky") return "draft";
  return "reschedule";
}

export const returnedStatus = finishStatus;

export type WaitLookup = { jobId: string; business: string; statusNow: string };

/** kw pauses every reminder for the job and opens an optional follow-up date. kr sets In Progress. */
export async function applyWaitCallback(input: {
  update: unknown;
  secret: string;
  expectedChatId: string;
  origin: string;
  now?: number;
  lookup: (id: string) => Promise<WaitLookup | null>;
  pause: (jobId: string, chaseId: string, status: string, statusNow: string) => Promise<void>;
  resume: (jobId: string, chaseId: string, status: string) => Promise<void>;
  send: (method: string, body: Record<string, unknown>) => Promise<boolean>;
}): Promise<"ignored" | "chat" | "unknown" | "paused" | "resumed"> {
  const query = callbackQuery(input.update);
  const data = query && typeof query.data === "string" ? query.data : "";
  const parsed = readSignedCallback(data, input.secret, ["kw", "kr"]);
  if (!parsed || !query || typeof query.id !== "string") return "ignored";
  if (!input.expectedChatId || chatOf(query) !== input.expectedChatId) {
    await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "未授权" });
    return "chat";
  }
  const row = await input.lookup(parsed.id);
  if (!row) {
    await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "找不到这条跟进" });
    return "unknown";
  }
  if (parsed.prefix === "kr") {
    await input.resume(row.jobId, parsed.id, resumeWorkStatus);
    await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "可以开工" });
    return "resumed";
  }
  const status = waitingStatus(row.business);
  await input.pause(row.jobId, parsed.id, status, row.statusNow);
  const url = pageUrl(input.origin, "wait", row.jobId, parsed.id, input.secret, input.now ?? Date.now());
  await input.send("answerCallbackQuery", { callback_query_id: query.id, text: `已暂停：${status}` });
  await input.send("sendMessage", {
    chat_id: input.expectedChatId,
    text: `已暂停。可以选一个跟进日期，也可以不选，14 天后再提醒。\n${url}`,
    reply_markup: resumeKeyboard(parsed.id, input.secret, signedCallback),
  });
  return "paused";
}
