import { requireJobsUser } from "@/lib/jobs-app/guard";
import { parseWorkbenchBusiness } from "@/lib/platform/workbench/aggregator";
import { runWorkbenchSync } from "@/lib/platform/workbench/sync";

export const maxDuration = 30;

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
  const result = await runWorkbenchSync({ business });
  return workbenchJson(result);
}
