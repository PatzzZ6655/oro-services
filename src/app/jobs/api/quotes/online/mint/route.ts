import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { handleStaffMintQuote } from "@/lib/platform/quotes/online/handle";

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const response = await handleStaffMintQuote(request);
  const body = await response.json();
  return jobsJson(body, response.status);
}
