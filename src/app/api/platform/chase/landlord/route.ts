import { connection } from "next/server";
import { chaseEnabled, newChaseId, readChasePageToken } from "@/lib/job-status/chase";
import { openChaseQuery } from "@/lib/job-status/chase-store";
import { planLandlordStart } from "@/lib/job-status/landlord";

export async function POST(request: Request): Promise<Response> {
  await connection();
  const body = (await request.json().catch(() => null)) as {
    token?: unknown;
    name?: unknown;
    phone?: unknown;
    email?: unknown;
    photo?: { mimeType?: unknown; data?: unknown } | null;
  } | null;
  const token = typeof body?.token === "string" ? body.token : "";
  const page = readChasePageToken(token, process.env.TELEGRAM_WEBHOOK_SECRET ?? "");
  if (!page || page.kind !== "landlord") return Response.json({ saved: false, message: "这个链接无效或已过期。" }, { status: 400 });
  if (!chaseEnabled(process.env)) return Response.json({ saved: false, sends: false, message: "跟进提醒是关着的。没有保存。" });
  try {
    const opened = await openChaseQuery();
    if ("note" in opened) return Response.json({ saved: false, message: opened.note }, { status: 503 });
    const rows = await opened.query<{ address: string | null; brand: string | null }>(
      `SELECT c.address, COALESCE(NULLIF(c.brand, ''), j.business, '') AS brand
       FROM platform.tenant_chases c
       LEFT JOIN platform.jobs j ON j.notion_id = c.job_id
       WHERE c.id = $1 AND c.job_id = $2`,
      [page.chaseId, page.jobId],
    );
    const row = rows[0];
    if (!row) return Response.json({ saved: false, message: "找不到这条跟进。" }, { status: 404 });
    const brand = row.brand === "emporo" ? "Emporo Plumbing" : row.brand === "emoro" ? "Emoro Building" : row.brand || "Emoro Building";
    const mime = body?.photo && typeof body.photo.mimeType === "string" ? body.photo.mimeType : "";
    const data = body?.photo && typeof body.photo.data === "string" ? body.photo.data : "";
    const plan = planLandlordStart({
      chaseId: page.chaseId,
      jobId: page.jobId,
      name: typeof body?.name === "string" ? body.name : "",
      phone: typeof body?.phone === "string" ? body.phone : "",
      email: typeof body?.email === "string" ? body.email : "",
      brand,
      address: row.address ?? "",
      photoId: newChaseId(),
      photo: mime && data ? { mimeType: mime, data } : null,
    });
    if (!plan.ok) return Response.json({ saved: false, message: plan.message }, { status: 400 });
    if (plan.photo) {
      if (/\bDELETE\b/i.test(plan.photo.text)) return Response.json({ saved: false, message: "The photo was not stored." }, { status: 500 });
      await opened.query(plan.photo.text, plan.photo.params);
    }
    await opened.query(plan.chase.text, plan.chase.params);
    return Response.json({
      saved: true,
      sends: false,
      writesNotion: false,
      status: plan.status,
      sms: plan.sms,
      message: `已开始联系房东。状态（影子）：${plan.status}。没有发送。`,
    });
  } catch {
    return Response.json({ saved: false, message: "没有保存。" }, { status: 503 });
  }
}
