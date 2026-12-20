import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { deleteDeskJob } from "@/lib/jobs-app/job-delete";
import { isBusiness } from "@/lib/jobs-app/types";

export const maxDuration = 30;

export async function POST(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) {
    const staff = await currentUser().catch(() => null);
    if (!staff) return denied;
  }
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const business = body?.business;
  const jobId = typeof body?.jobId === "string" ? body.jobId : "";
  if (!isBusiness(business) || !jobId) return jobsJson({ ok: false, message: "Choose a job." }, 400);
  const deleted = await deleteDeskJob({
    business,
    jobId,
    confirm: body?.confirm === true,
  });
  if (!deleted.ok) return jobsJson({ ok: false, message: deleted.message }, deleted.status);
  return jobsJson({ ok: true, jobId: deleted.jobId, neon: deleted.neon, notion: deleted.notion, message: deleted.message });
}
