import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { jobsCookieValue, readJobsSession } from "@/lib/jobs-app/session";
import { handleStaffWithdrawQuote } from "@/lib/platform/quotes/online/handle";

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const session = await readJobsSession(jobsCookieValue(request));
  const response = await handleStaffWithdrawQuote(request, session?.email ?? "");
  const body = await response.json();
  return jobsJson(body, response.status);
}
