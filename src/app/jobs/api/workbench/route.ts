import {jobsCookieValue,readJobsSession} from "@/lib/jobs-app/session";
import { requireJobsUser } from "@/lib/jobs-app/guard";
import { workbenchBootstrap } from "@/lib/platform/workbench/handle";

export const maxDuration = 30;

function workbenchJson(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store, private" },
  });
}

export async function GET(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const session=await readJobsSession(jobsCookieValue(request));
  try{return workbenchJson(await workbenchBootstrap(request.url,session?.email??""));}catch{return workbenchJson({ok:false,message:"Workflow status could not be verified."},503)}
}
