import {jobsCookieValue,readJobsSession} from "@/lib/jobs-app/session";
import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { deskListScope, type DeskListScope } from "@/lib/jobs-app/desk-list";
import { loadDeskPayload } from "@/lib/jobs-app/desk-load";
import { isBusiness, type Business } from "@/lib/jobs-app/types";

export const maxDuration = 60;

export async function POST(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const input = body && typeof body === "object" ? body as { business?: unknown; scope?: unknown } : {};
  const business: Business = isBusiness(input.business) ? input.business : "emoro";
  const scope: DeskListScope = deskListScope(input.scope);
  try{const session=await readJobsSession(jobsCookieValue(request));return jobsJson(await loadDeskPayload(business, scope,undefined,session?.email??""))}catch{return jobsJson({ok:false,message:"The job data sources could not be verified. Refresh before retrying."},503)}
}
