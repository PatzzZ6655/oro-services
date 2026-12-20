import { randomBytes } from "node:crypto";
import { chaseEnabled, chaseWindow, readSignedCallback, signedCallback } from "@/lib/job-status/chase";
import { handledEditBody } from "@/lib/job-status/telegram-dispatch";
import { addressLine, alertTidyEnabled, escapeHtml, tidyFields, tidyText, withUrlRow, type InlineButton } from "@/lib/job-status/alert-format";
import { melbourneYmd } from "@/lib/jobs-app/note-groups";
import { listJobNotes, patchJobNoteItems, type ReadNote } from "@/lib/jobs-app/job-notes-store";
import {
  absoluteStaffUrl,
  opportunityAfterAction,
  opportunityDue,
  opportunityJobHref,
  opportunityNoteHref,
  opportunityPhotosHref,
  opportunityQuoteHref,
} from "@/lib/jobs-app/opportunity";

type Send = (method: string, body: Record<string, unknown>) => Promise<boolean>;

/** Pat-only Telegram text. It has no phone number and does not ask anyone else to be contacted. */
export function opportunityReminderText(input: {
  address: string;
  suggested: string;
  observed: string;
  jobHref: string;
  quoteHref: string;
  noteHref: string;
  photosHref: string;
}): string {
  return [
    "以后的机会",
    input.address.trim() || "（没有地址）",
    input.suggested.trim() ? `建议：${input.suggested.trim()}` : "",
    input.observed.trim() ? `看到：${input.observed.trim()}` : "",
    input.jobHref ? `工单：${input.jobHref}` : "",
    input.quoteHref ? `报价草稿：${input.quoteHref}` : "",
    input.photosHref ? `照片：${input.photosHref}` : "",
    `笔记：${input.noteHref}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** LUM-82 tidy layout (only when TELEGRAM_ALERT_TIDY=1): links move into buttons, silent. */
export function opportunityReminderTidyText(input: { address: string; suggested: string; observed: string }): string {
  const notes = [input.suggested.trim() ? `建议：${input.suggested.trim()}` : "", input.observed.trim() ? `看到：${input.observed.trim()}` : ""].filter(Boolean).join(" · ");
  return tidyText({ emoji: "💡", title: "以后的机会", details: [addressLine(input.address), escapeHtml(notes)] });
}

export function opportunityTidyLinks(input: { jobHref: string; quoteHref: string; noteHref: string; photosHref: string }): InlineButton[] {
  return [
    input.jobHref ? { text: "工单", url: input.jobHref } : null,
    input.quoteHref ? { text: "报价草稿", url: input.quoteHref } : null,
    input.photosHref ? { text: "照片", url: input.photosHref } : null,
    input.noteHref ? { text: "笔记", url: input.noteHref } : null,
  ].flatMap((b) => (b ? [b] : []));
}

function newOpportunityToken(): string {
  return randomBytes(8).toString("hex");
}

function opportunityKeyboard(token: string, secret: string): { inline_keyboard: { text: string; callback_data: string }[][] } {
  return {
    inline_keyboard: [[
      { text: "Done", callback_data: signedCallback("od", token, secret) },
      { text: "Snooze 1 month", callback_data: signedCallback("os", token, secret) },
    ]],
  };
}

function todayOf(now: Date): string {
  return melbourneYmd(now);
}

function asOpportunity(note: ReadNote) {
  return {
    done: note.items.done === true,
    remindOn: note.items.remindOn ?? "",
    remindedOn: note.items.remindedOn ?? "",
    token: note.items.remindToken ?? "",
  };
}

/** Due opportunities for Pat. No tenant, PM, SMS, or email is involved. */
export async function sendOpportunityReminders(input: {
  env: NodeJS.ProcessEnv | { CHASE_REMINDERS_ENABLED?: string; TELEGRAM_ALERT_CHAT_ID?: string; TELEGRAM_WEBHOOK_SECRET?: string };
  now?: Date;
  send: Send;
  origin?: string;
}): Promise<number> {
  const now = input.now ?? new Date();
  if (!chaseEnabled(input.env) || !chaseWindow(now)) return 0;
  const chatId = input.env.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
  const secret = input.env.TELEGRAM_WEBHOOK_SECRET?.trim() ?? "";
  if (!chatId || secret.length < 16) return 0;
  const listed = await listJobNotes();
  if (!listed.ok) return 0;
  const today = todayOf(now);
  let sent = 0;
  for (const note of listed.notes) {
    if (note.type !== "opportunity" || note.items.deleted === true || note.items.draft === true) continue;
    const fields = asOpportunity(note);
    if (!opportunityDue(fields, today)) continue;
    const business = note.items.business === "emoro" || note.items.business === "emporo" ? note.items.business : "";
    const address = note.items.address?.trim() || note.title;
    const token = newOpportunityToken();
    const text = opportunityReminderText({
      address,
      suggested: note.items.suggested ?? "",
      observed: note.items.observed ?? "",
      jobHref: absoluteStaffUrl(opportunityJobHref({ jobId: note.jobId, business }), input.origin),
      quoteHref: absoluteStaffUrl(opportunityQuoteHref({ jobId: note.jobId, business, address, title: note.title }), input.origin),
      noteHref: absoluteStaffUrl(opportunityNoteHref(note.id), input.origin),
      photosHref: absoluteStaffUrl(opportunityPhotosHref(note.jobId), input.origin),
    });
    const tidy = alertTidyEnabled(input.env);
    const links = { jobHref: absoluteStaffUrl(opportunityJobHref({ jobId: note.jobId, business }), input.origin), quoteHref: absoluteStaffUrl(opportunityQuoteHref({ jobId: note.jobId, business, address, title: note.title }), input.origin), noteHref: absoluteStaffUrl(opportunityNoteHref(note.id), input.origin), photosHref: absoluteStaffUrl(opportunityPhotosHref(note.jobId), input.origin) };
    const delivered = await input.send("sendMessage", {
      chat_id: chatId,
      text: tidy ? opportunityReminderTidyText({ address, suggested: note.items.suggested ?? "", observed: note.items.observed ?? "" }) : text,
      reply_markup: tidy
        ? (() => { const board = withUrlRow(opportunityKeyboard(token, secret), opportunityTidyLinks(links)); return board; })()
        : opportunityKeyboard(token, secret),
      ...(tidy ? tidyFields(true) : { disable_web_page_preview: true }),
    });
    if (!delivered) continue;
    const marked = await patchJobNoteItems(note.id, { remindedOn: fields.remindOn, remindToken: token });
    if (marked.ok) sent += 1;
  }
  return sent;
}

type CallbackQuery = {
  id?: unknown;
  data?: unknown;
  message?: { message_id?: unknown; text?: unknown; chat?: { id?: unknown } };
};

/** Done hides later reminders. Snooze moves the same note one month. */
export async function applyOpportunityCallback(input: {
  update: unknown;
  secret: string;
  expectedChatId: string;
  now?: Date;
  send: Send;
}): Promise<"ignored" | "chat" | "unknown" | "done" | "snoozed"> {
  const update = input.update;
  const query = update && typeof update === "object" ? (update as { callback_query?: CallbackQuery }).callback_query : undefined;
  const data = query && typeof query.data === "string" ? query.data : "";
  const parsed = readSignedCallback(data, input.secret, ["od", "os"]);
  if (!parsed || !query || typeof query.id !== "string") return "ignored";
  const chat = query.message?.chat?.id;
  const chatId = typeof chat === "number" || typeof chat === "string" ? String(chat) : "";
  if (!input.expectedChatId || chatId !== input.expectedChatId) {
    await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "未授权" });
    return "chat";
  }
  const listed = await listJobNotes();
  const note = listed.ok ? listed.notes.find((item) => item.items.remindToken === parsed.id) : undefined;
  if (!note) {
    await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "找不到这条跟进" });
    return "unknown";
  }
  const today = todayOf(input.now ?? new Date());
  const next = opportunityAfterAction(
    {
      observed: note.items.observed ?? "",
      suggested: note.items.suggested ?? "",
      remindOn: note.items.remindOn ?? "",
      remindedOn: note.items.remindedOn ?? "",
      done: note.items.done === true,
      remindToken: note.items.remindToken ?? "",
    },
    parsed.prefix === "od" ? "done" : "snooze",
    today,
  );
  const saved = await patchJobNoteItems(note.id, {
    done: next.done,
    remindOn: next.remindOn,
    remindedOn: next.remindedOn,
    remindToken: next.remindToken,
  });
  if (!saved.ok) {
    await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "找不到这条跟进" });
    return "unknown";
  }
  const label = parsed.prefix === "od" ? "Done" : "Snoozed 1 month";
  await input.send("answerCallbackQuery", { callback_query_id: query.id, text: label });
  const messageId = typeof query.message?.message_id === "number" ? query.message.message_id : null;
  const text = typeof query.message?.text === "string" ? query.message.text : "";
  if (messageId !== null && !text.includes("✅ 已处理")) {
    await input.send("editMessageText", handledEditBody({
      chatId: input.expectedChatId,
      messageId,
      text,
      entities: (query.message as { entities?: unknown } | undefined)?.entities,
      now: input.now,
    }));
  }
  return parsed.prefix === "od" ? "done" : "snoozed";
}
