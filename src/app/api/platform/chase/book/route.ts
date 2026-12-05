import { connection } from "next/server";
import { chaseEnabled, readChasePageToken } from "@/lib/job-status/chase";
import { loadChase, openChaseQuery, storeBooking } from "@/lib/job-status/chase-store";

export async function POST(request: Request): Promise<Response> {
  await connection();
  const body = (await request.json().catch(() => null)) as { token?: unknown; date?: unknown; time?: unknown } | null;
  const token = typeof body?.token === "string" ? body.token : "";
  const date = typeof body?.date === "string" ? body.date.trim() : "";
  const time = typeof body?.time === "string" ? body.time.trim() : "";
  const page = readChasePageToken(token, process.env.TELEGRAM_WEBHOOK_SECRET ?? "");
  if (!page || page.kind !== "book" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    return Response.json({ saved: false, message: "这个链接无效或已过期。" }, { status: 400 });
  }
  if (!chaseEnabled(process.env)) return Response.json({ saved: false, sends: false, message: "跟进提醒是关着的。没有保存。" });
  try {
    const opened = await openChaseQuery();
    if ("note" in opened) return Response.json({ saved: false, message: opened.note }, { status: 503 });
    const chase = await loadChase(opened.query, page.chaseId);
    if (!chase || chase.jobId !== page.jobId) return Response.json({ saved: false, message: "找不到这条跟进。" }, { status: 404 });
    const booked = await storeBooking(opened.query, page.chaseId, `${date}T${time}`, chase.address, "emoro", chase.jobId);
    return Response.json({
      saved: true,
      sends: false,
      writesNotion: false,
      status: booked.status,
      calendar: booked.calendar,
      message: `已记下 ${date} ${time}。状态（影子）：${booked.status}。日历没有创建。没有发送，也没有改 Notion。`,
    });
  } catch {
    return Response.json({ saved: false, message: "没有保存。" }, { status: 503 });
  }
}
