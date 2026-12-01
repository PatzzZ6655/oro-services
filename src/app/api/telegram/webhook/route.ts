import { connection } from "next/server";
import { siteUrl } from "@/lib/content";
import { applyChaseCallback, chaseEnabled, postTelegram, webhookAuthorized } from "@/lib/job-status/chase";
import { loadChase, openChaseQuery } from "@/lib/job-status/chase-store";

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
  try {
    const opened = await openChaseQuery();
    if ("note" in opened) return Response.json({ ok: false }, { status: 503 });
    const reason = await applyChaseCallback({
      update,
      secret,
      expectedChatId: chatId,
      origin: siteUrl,
      lookup: (id) => loadChase(opened.query, id),
      send: (method, body) => postTelegram(token, method, body, fetch),
    });
    return Response.json({ ok: reason !== "chat", reason });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
