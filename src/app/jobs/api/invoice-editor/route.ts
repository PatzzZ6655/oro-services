import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";

export const maxDuration = 30;

/** No old catalogue pricing is served to staff after retirement. The pure preview helpers remain for isolated historical regression tests. */
export async function GET(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  return jobsJson({ok:false,message:"This standalone example editor has been retired. Open the work order to use the current Tax Invoice workspace."},410);
}
export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  return jobsJson({ok:false,message:"This standalone example editor has been retired. Open the work order to use the current Tax Invoice workspace."},410);
}
