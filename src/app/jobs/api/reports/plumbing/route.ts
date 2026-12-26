import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { handlePlumbingReportPost, plumbingReportBootstrap } from "@/lib/platform/reports/plumbing/handle";

export const maxDuration = 30;

export async function GET(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  return jobsJson(plumbingReportBootstrap());
}

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
  }
  const result = await handlePlumbingReportPost(body);
  return jobsJson(result.body, result.status);
}
