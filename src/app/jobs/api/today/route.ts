import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { jobsTodayEnabled, listJobsToday } from "@/lib/jobs-app/jobs-today";
import { listToday } from "@/lib/jobs-app/webhooks";

export const maxDuration = 30;

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  if (jobsTodayEnabled()) {
    const combined = await listJobsToday();
    return jobsJson(combined.body, combined.status);
  }
  const result = await listToday();
  return jobsJson(result.body, result.status);
}
