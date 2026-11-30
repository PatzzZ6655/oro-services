import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { loadContactPreview } from "@/lib/platform/contacts/load";
import { contactsAutosaveLive } from "@/lib/platform/contacts/upsert";
import { runTenantUpsert } from "@/lib/platform/contacts/upsert-live";

export async function POST(request: Request) {
  await connection();
  const user = await currentUser();
  if (!user) return Response.json({ error: "Sign in first." }, { status: 401 });
  if (!contactsAutosaveLive()) return Response.json({ error: "Saving is off." }, { status: 409 });
  let jobId = "";
  try {
    const body = (await request.json()) as { jobId?: unknown };
    jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
  } catch {
    jobId = "";
  }
  if (!jobId) return Response.json({ error: "Choose a job." }, { status: 400 });
  const preview = await loadContactPreview();
  const job = preview.jobs.find((item) => item.id === jobId);
  if (!job) return Response.json({ error: "That job is not on the list." }, { status: 404 });
  try {
    const result = await runTenantUpsert(job, user.email);
    return Response.json({ ok: true, written: result.written, reason: result.reason });
  } catch {
    return Response.json({ error: "Google Contacts could not be updated." }, { status: 502 });
  }
}
