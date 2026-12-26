import { requireJobsUser } from "@/lib/jobs-app/guard";
import { jobsCookieValue, readJobsSession } from "@/lib/jobs-app/session";
import { runSweepExecute, sweepExecuteErrorBody, sweepExecuteLedgerSnapshot } from "@/lib/platform/sweep/execute-handle";

export const maxDuration = 30;

function sweepJson(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store, private" },
  });
}

export async function GET(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) {
    const body = await denied.json().catch(() => ({ ok: false, error: "unauthorized", message: "Sign in again." }));
    return sweepJson(body, denied.status);
  }
  return sweepJson(sweepExecuteLedgerSnapshot());
}

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) {
    const body = await denied.json().catch(() => ({ ok: false, error: "unauthorized", message: "Sign in again." }));
    return sweepJson(body, denied.status);
  }
  const session = await readJobsSession(jobsCookieValue(request));
  if (!session) {
    return sweepJson({ ok: false, error: "unauthorized", message: "Sign in again." }, 401);
  }

  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const input = body && typeof body === "object" ? body as Record<string, unknown> : {};
  try {
    return sweepJson(await runSweepExecute(input, session.email));
  } catch (caught) {
    return sweepJson(sweepExecuteErrorBody(caught), 400);
  }
}
