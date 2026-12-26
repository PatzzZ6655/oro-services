import { requireJobsUser } from "@/lib/jobs-app/guard";
import { runSweepScan, sweepErrorBody } from "@/lib/platform/sweep/handle";
import { GooglePhotosUnattendedError } from "@/lib/platform/sweep/adapters";

export const maxDuration = 30;

function sweepJson(body: unknown, status = 200): Response {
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
  const input = body && typeof body === "object" ? body as { source?: unknown } : {};
  try {
    return sweepJson(await runSweepScan({ source: input.source }));
  } catch (caught) {
    const status = caught instanceof GooglePhotosUnattendedError ? 400 : 500;
    return sweepJson(sweepErrorBody(caught), status);
  }
}
