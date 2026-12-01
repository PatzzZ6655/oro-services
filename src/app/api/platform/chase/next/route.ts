import { connection } from "next/server";
import { chaseEnabled, readChasePageToken } from "@/lib/job-status/chase";
import { loadChase, openChaseQuery, storeNextStep } from "@/lib/job-status/chase-store";

export async function POST(request: Request): Promise<Response> {
  await connection();
  const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
  const token = typeof body?.token === "string" ? body.token : "";
  const page = readChasePageToken(token, process.env.TELEGRAM_WEBHOOK_SECRET ?? "");
  if (!page || page.kind !== "next") return Response.json({ saved: false, message: "这个链接无效或已过期。" }, { status: 400 });
  if (!chaseEnabled(process.env)) return Response.json({ saved: false, sends: false, message: "跟进提醒是关着的。没有保存，也没有发送。" });
  try {
    const opened = await openChaseQuery();
    if ("note" in opened) return Response.json({ saved: false, message: opened.note }, { status: 503 });
    const chase = await loadChase(opened.query, page.chaseId);
    if (!chase || chase.jobId !== page.jobId) return Response.json({ saved: false, message: "找不到这条跟进。" }, { status: 404 });
    const saved = await storeNextStep(opened.query, chase, page.chaseId);
    return Response.json({
      saved: true,
      sends: false,
      writesNotion: false,
      nextStatus: saved.nextStatus,
      message: `已记下（影子）：${saved.nextStatus}。没有发送短信，也没有发送邮件。`,
    });
  } catch {
    return Response.json({ saved: false, message: "没有保存。" }, { status: 503 });
  }
}
