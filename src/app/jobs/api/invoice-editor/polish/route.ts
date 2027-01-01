import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";

export const maxDuration = 30;

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  return jobsJson({ok:false,message:"This standalone example editor has been retired. Open the work order to use the current Tax Invoice workspace."},410);
}
