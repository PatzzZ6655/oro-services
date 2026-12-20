export type InlineButton = { text: string; url?: string; callback_data?: string };
export type InlineKeyboard = { inline_keyboard: InlineButton[][] };

export function melbourneHandledStamp(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const pick = (type: Intl.DateTimeFormatPartTypes) => {
    const value = parts.find((part) => part.type === type)?.value ?? "00";
    return value === "24" ? "00" : value;
  };
  return `${pick("hour")}:${pick("minute")}`;
}

export function handledLine(now = new Date()): string {
  return `✅ 已处理 ${melbourneHandledStamp(now)}`;
}

/** Appends the done line once. A second tap keeps the first time. */
export function textWithHandled(text: string, now = new Date()): string {
  if (text.includes("✅ 已处理")) return text;
  const trimmed = text.replace(/\s+$/, "");
  return trimmed ? `${trimmed}\n${handledLine(now)}` : handledLine(now);
}

export function pageUrlKeyboard(text: string, url: string, extraRows: InlineButton[][] = []): InlineKeyboard {
  return { inline_keyboard: [[{ text, url }], ...extraRows] };
}

export function handledEditBody(input: {
  chatId: string;
  messageId: number;
  text: string;
  entities?: unknown;
  now?: Date;
  extraLines?: readonly string[];
  replyMarkup?: InlineKeyboard;
}): Record<string, unknown> {
  let text = textWithHandled(input.text, input.now);
  const extra = (input.extraLines ?? []).map((line) => line.trim()).filter(Boolean);
  if (extra.length > 0 && !extra.every((line) => text.includes(line))) {
    text = `${text}\n${extra.join("\n")}`;
  }
  const body: Record<string, unknown> = {
    chat_id: input.chatId,
    message_id: input.messageId,
    text,
    disable_web_page_preview: true,
    reply_markup: input.replyMarkup ?? { inline_keyboard: [] },
  };
  if (Array.isArray(input.entities) && input.entities.length > 0) body.entities = input.entities;
  return body;
}

type CallbackMessage = {
  message_id?: unknown;
  text?: unknown;
  entities?: unknown;
  chat?: { id?: unknown };
};

/** Marks the original reminder handled and, when a page is needed, puts a fresh URL button on it. */
export async function editOriginalReminder(input: {
  send: (method: string, body: Record<string, unknown>) => Promise<boolean>;
  chatId: string;
  message?: CallbackMessage;
  now?: Date;
  extraLines?: readonly string[];
  replyMarkup?: InlineKeyboard;
}): Promise<boolean> {
  const messageId = typeof input.message?.message_id === "number" ? input.message.message_id : null;
  if (messageId === null) return false;
  return input.send("editMessageText", handledEditBody({
    chatId: input.chatId,
    messageId,
    text: typeof input.message?.text === "string" ? input.message.text : "",
    entities: input.message?.entities,
    now: input.now,
    extraLines: input.extraLines,
    replyMarkup: input.replyMarkup,
  }));
}
