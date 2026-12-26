import { requireJobsUser } from "@/lib/jobs-app/guard";
import { sweepBootstrap } from "@/lib/platform/sweep/handle";

export const maxDuration = 30;

function sweepJson(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store, private" },
  });
}

export async function GET(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  return sweepJson(await sweepBootstrap());
}
