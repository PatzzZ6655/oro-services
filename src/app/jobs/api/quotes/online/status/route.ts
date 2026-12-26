import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { handleStaffQuoteStatus } from "@/lib/platform/quotes/online/handle";

export async function GET(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const response = await handleStaffQuoteStatus(request);
  const body = await response.json();
  return jobsJson(body, response.status);
}
