import { requireJobsUser } from "@/lib/jobs-app/guard";
import { runWorkbenchIntelligence } from "@/lib/platform/workbench/intelligence/handle";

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
  const input = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const result = await runWorkbenchIntelligence({
    business: input.business,
    jobIds: input.jobIds,
    executedIdempotencyKeys: input.executedIdempotencyKeys,
    reviewItems: input.reviewItems,
  });
  return workbenchJson(result);
}
