import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { loadContactPreview } from "@/lib/platform/contacts/load";
import { jobForPlan, saveHttpResult } from "@/lib/platform/contacts/upsert";
import { runTenantUpsert } from "@/lib/platform/contacts/upsert-live";

export async function POST(request: Request) {
  await connection();
  const user = await currentUser();
  if (!user) return Response.json({ error: "Sign in first." }, { status: 401 });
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
    const result = await runTenantUpsert(jobForPlan(job), user.email);
    const http = saveHttpResult(result);
    return Response.json(http.body, { status: http.status });
  } catch {
    return Response.json({ error: "Google Contacts could not be updated." }, { status: 502 });
  }
}
