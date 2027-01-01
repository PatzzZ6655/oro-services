import { requireDrawingUser } from "@/lib/draw/http";
import { staffRole } from "@/lib/auth/session";
import { runtimeDatabaseTargetEvidence } from "@/lib/platform/database-target";

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" },
  });
}

// Owner-only configuration evidence. No DB connection, DDL, external
// call, or request-controlled target. A future cleanup may delete this route.
export async function GET(request: Request): Promise<Response> {
  const user = await requireDrawingUser(request);
  if (user instanceof Response) return user;
  if (staffRole(user.email) !== "owner") return json({ ok: false, message: "This request is not authorized." }, 403);
  if (process.env.VERCEL_ENV !== "production") return json({ ok: false, reason: "production_only" }, 409);
  const deploymentSha = process.env.VERCEL_GIT_COMMIT_SHA ?? "";
  if (!/^[a-f0-9]{40}$/.test(deploymentSha)) return json({ ok: false, reason: "deployment_unverified" }, 409);
  return json({ ...runtimeDatabaseTargetEvidence(), deploymentSha });
}
