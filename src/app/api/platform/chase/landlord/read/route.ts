import { connection } from "next/server";
import { chaseEnabled, readChasePageToken } from "@/lib/job-status/chase";
import { landlordPhoto } from "@/lib/job-status/landlord";
import { extractLandlordCard } from "@/lib/sms-reply";

export async function POST(request: Request): Promise<Response> {
  await connection();
  const body = (await request.json().catch(() => null)) as { token?: unknown; image?: { mimeType?: unknown; data?: unknown } } | null;
  const token = typeof body?.token === "string" ? body.token : "";
  const page = readChasePageToken(token, process.env.TELEGRAM_WEBHOOK_SECRET ?? "");
  if (!page || page.kind !== "landlord") return Response.json({ message: "这个链接无效或已过期。" }, { status: 400 });
  if (!chaseEnabled(process.env)) return Response.json({ message: "跟进提醒是关着的。" }, { status: 403 });
  const image = landlordPhoto(typeof body?.image?.mimeType === "string" ? body.image.mimeType : "", typeof body?.image?.data === "string" ? body.image.data : "");
  if (!image) return Response.json({ message: "That photo could not be read." }, { status: 400 });
  const read = await extractLandlordCard(image);
  if (!read.ok) return Response.json({ message: read.message }, { status: read.status });
  return Response.json({ name: read.card.name, phone: read.card.phone, email: read.card.email });
}
