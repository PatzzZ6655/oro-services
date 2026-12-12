import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { isBusiness } from "@/lib/jobs-app/types";
import { searchParentJobs } from "@/lib/platform/jobs/job-link";

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as { business?: unknown; address?: unknown; query?: unknown } | null;
  const business = body?.business;
  if (!isBusiness(business)) return jobsJson({ ok: false, message: "Choose Emoro or Emporo." }, 400);
  const jobs = await searchParentJobs({
    business,
    address: typeof body?.address === "string" ? body.address : "",
    query: typeof body?.query === "string" ? body.query : "",
  });
  return jobsJson({ ok: true, jobs });
}
