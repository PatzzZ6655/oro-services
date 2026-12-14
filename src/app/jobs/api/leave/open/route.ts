import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { loadOpenDepartures, pickOpenDeparture } from "@/lib/jobs-app/open-departure";
import { isBusiness } from "@/lib/jobs-app/types";

export const maxDuration = 30;

export async function GET(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const url = new URL(request.url);
  const jobId = url.searchParams.get("job") ?? "";
  const business = url.searchParams.get("business") ?? "";
  const rows = await loadOpenDepartures(jobId);
  const visit = pickOpenDeparture(rows, { jobId, business: isBusiness(business) ? business : "" });
  return jobsJson({ ok: true, visit });
}
