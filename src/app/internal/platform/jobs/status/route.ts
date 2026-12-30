import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { staffRole } from "@/lib/auth/session";
import { commitStatusEdit, type StatusEditInput } from "@/lib/job-status/edit";
import { savePlatformStatus, statusDatabaseReady } from "@/lib/job-status/status-store";

const notionVersion = "2025-09-03";

export async function POST(request: Request) {
  await connection();
  const user = await currentUser();
  if (!user || staffRole(user.email) !== "owner") {
    return Response.json({ ok: false, message: "Only the owner can change a job status." }, { status: 403 });
  }
  if (neonOnlyOn()) return Response.json({ ok: false, message: "This old status editor is retired. Use the current job list." }, { status: 410 });
  const body = (await request.json().catch(() => null)) as Partial<StatusEditInput> | null;
  if (!body || (body.business !== "emoro" && body.business !== "emporo") || typeof body.jobId !== "string" || typeof body.to !== "string") {
    return Response.json({ ok: false, message: "That status change was not valid." }, { status: 400 });
  }
  const result = await commitStatusEdit({
    business: body.business,
    jobId: body.jobId,
    from: typeof body.from === "string" ? body.from : "",
    to: body.to,
    phone: typeof body.phone === "string" ? body.phone : "",
  }, {
    ready: statusDatabaseReady,
    writeNotion: writeNotionStatus,
    writePlatform: (change) => savePlatformStatus(change, user.email),
  });
  const status = result.ok ? 200 : result.notion ? 502 : 409;
  return Response.json({ ok: result.ok, message: result.message, label: result.label ?? "" }, { status });
}

async function writeNotionStatus(pageId: string, body: { properties: { Status: { select: { name: string } } } }): Promise<{ ok: boolean; message: string }> {
  const { neonOwnsJobId, writeOwnedJobPatch } = await import("@/lib/platform/cutover/owned");
  if (await neonOwnsJobId(pageId)) {
    const wrote = await writeOwnedJobPatch({ jobId: pageId, properties: body.properties, notionPatch: async () => false });
    return wrote ? { ok: true, message: "The own database saved the status." } : { ok: false, message: "The own database did not save the status." };
  }
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return { ok: false, message: "Notion is not connected. Nothing was changed." };
  const response = await fetch(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify(body),
    cache: "no-store",
    redirect: "manual",
  });
  if (response.ok) return { ok: true, message: "Notion saved the status." };
  const json = (await response.json().catch(() => null)) as { message?: unknown } | null;
  const message = typeof json?.message === "string" && json.message.trim() ? json.message.trim().slice(0, 240) : "Notion did not save the status.";
  return { ok: false, message };
}
