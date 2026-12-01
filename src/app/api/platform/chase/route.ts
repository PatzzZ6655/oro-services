import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { chaseEnabled } from "@/lib/job-status/chase";
import { openChaseQuery, saveChase } from "@/lib/job-status/chase-store";

export async function POST(request: Request): Promise<Response> {
  await connection();
  const user = await currentUser();
  if (!user) return Response.json({ recorded: false }, { status: 401 });
  if (!chaseEnabled(process.env)) return Response.json({ recorded: false, reason: "Chase reminders are off.", sends: false });
  const body = (await request.json().catch(() => null)) as {
    jobId?: unknown;
    step?: unknown;
    status?: unknown;
    phone?: unknown;
    name?: unknown;
    address?: unknown;
    brand?: unknown;
  } | null;
  const step = body?.step === 1 || body?.step === 2 ? body.step : 0;
  if (!step || typeof body?.jobId !== "string") return Response.json({ recorded: false, sends: false }, { status: 400 });
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  try {
    const opened = await openChaseQuery();
    if ("note" in opened) return Response.json({ recorded: false, reason: opened.note, sends: false });
    const saved = await saveChase(opened.query, {
      jobId: body.jobId,
      step,
      status: text(body.status),
      phone: text(body.phone),
      tenantName: text(body.name),
      address: text(body.address),
      brand: text(body.brand),
    });
    return Response.json({ recorded: true, ...saved });
  } catch {
    return Response.json({ recorded: false, reason: "The chase was not saved.", sends: false }, { status: 503 });
  }
}
