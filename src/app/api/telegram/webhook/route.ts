import { connection } from "next/server";
import { receiveTelegramUpdate, webhookHeaderOk } from "@/lib/platform/feedback/telegram-live";

export async function POST(request: Request): Promise<Response> {
  await connection();
  if (!webhookHeaderOk(request.headers.get("x-telegram-bot-api-secret-token"))) {
    return Response.json({ ok: false }, { status: 401 });
  }
  const update = await request.json().catch(() => null);
  const result = await receiveTelegramUpdate(update);
  const unavailable = result.reason.includes("database") || result.reason.includes("Refusing") || result.reason.includes("not connected");
  return Response.json({ ok: result.ok }, { status: unavailable ? 503 : 200 });
}
