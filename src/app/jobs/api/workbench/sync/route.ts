import {a12Enabled} from "@/lib/platform/workbench/a12/schema";
import {openA12Query} from "@/lib/platform/workbench/a12/runtime";
import {runA12Sync} from "@/lib/platform/workbench/a12/sync";
import {A12Conflict} from "@/lib/platform/workbench/a12/store";
import { requireJobsUser } from "@/lib/jobs-app/guard";
import { parseWorkbenchBusiness } from "@/lib/platform/workbench/aggregator";
import { runWorkbenchSync } from "@/lib/platform/workbench/sync";

export const maxDuration = 60;

function workbenchJson(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store, private" },
  });
}

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const input = body && typeof body === "object" ? body as { business?: unknown } : {};
  const url = new URL(request.url);
  const business = parseWorkbenchBusiness(input.business ?? url.searchParams.get("business"));
  if(a12Enabled()){try{return workbenchJson(await runA12Sync({query:await openA12Query(),business}))}catch(e){return workbenchJson({ok:false,message:e instanceof A12Conflict?"Workbench changed during refresh; retry.":"Workbench storage or sources unavailable. Existing records were not replaced."},e instanceof A12Conflict?409:503)}}
  const result = await runWorkbenchSync({ business });
  return workbenchJson(result);
}
